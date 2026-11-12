import { redirect } from 'next/navigation'
/**
 * 未入金の一覧。
 *
 * 【この画面が答える問い】
 *   ① 回収できていないお金はいくらか
 *   ② そのうち期日を過ぎているのはいくらか（催促すべきもの）
 *   ③ どの取引先に、どれだけ、どれくらい古く残っているか
 *   ④ 具体的にどの請求書か
 *
 *   上から順にこの 4 つを並べる。合計だけでは動けず、
 *   請求書の一覧だけでは全体が見えないため、両方を 1 枚に置く。
 *
 * 【数えるのは送信済みの請求書だけ】
 *   下書き・承認待ち・予約済みはまだ相手に届いていない。
 *   届いていないものを未入金に数えると、回収すべき金額が水増しされる。
 *
 * 【色だけで意味を伝えない】
 *   期日超過は赤くするが、同じ行に「期日超過」「○ 日超過」の文字も出す。
 *   印刷しても、色が見えにくくても、同じことが読める。
 */

import Link from 'next/link'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { formatDate } from '@/modules/invoices/domain/invoice'
import {
  AGING_BUCKETS,
  AGING_BUCKET_LABELS,
  DUE_SOON_DAYS,
  RECEIVABLE_STATE_LABELS,
  daysBetween,
  receivableState,
  receivableStateTone,
  summariseReceivables,
} from '@/modules/invoices/domain/receivable'
import { listReceivables } from '@/modules/invoices/repository'

export const metadata = { title: '未入金' }

const YEN = new Intl.NumberFormat('ja-JP')

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function UnpaidInvoicesPage() {
  const context = await requireMember()
  // 会社設定で請求書を止めているときは開かない（2026-11-12）
  if (!context.settings.invoice_enabled) redirect('/settings/no-permission')

  // 未入金は会社全体のお金の話なので、自分の分だけを見る人には出さない
  if (!can(context.access, 'invoice.view_all')) {
    return (
      <main>
        <h1>未入金</h1>
        <p className="notice">この画面を見る権限がありません。</p>
      </main>
    )
  }

  const today = todayInJst()
  const receivables = await listReceivables(context.organizationId, { onlyOpen: true })
  const summary = summariseReceivables(receivables, today)

  return (
    <main>
      <div className="page-head">
        <h1>未入金</h1>
        <Link href="/invoices" className="button secondary">
          請求書の一覧
        </Link>
      </div>

      <p className="muted">
        送信済みの請求書のうち、入金がまだ終わっていないものです。
        入金は請求書の詳細画面から記録します（管理者のみ）。
        期日の{DUE_SOON_DAYS} 日前から「まもなく期日」として出します。
      </p>

      {summary.outstandingCount === 0 ? (
        <section className="panel">
          <h2>未入金はありません</h2>
          <p className="muted">
            送信済みの請求書はすべて入金済みとして記録されています。
            入金を記録していない請求書があると、ここに出ます。
          </p>
        </section>
      ) : (
        <>
          {summary.overdueCount > 0 && (
            <div className="notice error" role="status">
              支払期日を過ぎた請求書が <strong>{summary.overdueCount} 件</strong>・
              <strong>{YEN.format(summary.overdueTotal)} 円</strong>あります。
            </div>
          )}

          <section className="panel">
            <h2>いまの状況</h2>
            <div className="stat-grid">
              <div className="stat">
                <div className="stat-label">未入金の合計</div>
                <div className="stat-value">{YEN.format(summary.outstandingTotal)}</div>
                <div className="stat-hint">{summary.outstandingCount} 件</div>
              </div>
              <div className="stat emphasise">
                <div className="stat-label">期日超過</div>
                <div className="stat-value">{YEN.format(summary.overdueTotal)}</div>
                <div className="stat-hint">{summary.overdueCount} 件・催促の対象</div>
              </div>
              <div className="stat">
                <div className="stat-label">まもなく期日</div>
                <div className="stat-value">{YEN.format(summary.dueSoonTotal)}</div>
                <div className="stat-hint">
                  {summary.dueSoonCount} 件・{DUE_SOON_DAYS} 日以内
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">取引先</div>
                <div className="stat-value">{summary.byPartner.length}</div>
                <div className="stat-hint">残額のある取引先の数</div>
              </div>
            </div>
          </section>

          <section className="panel">
            <h2>どれくらい古いか</h2>
            <p className="muted">
              支払期日からの経過で分けています。古いものほど回収が難しくなるため、
              下にあるものから手を付けます。
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>区分</th>
                    <th className="amount">金額</th>
                    <th className="amount">件数</th>
                    <th className="amount">割合</th>
                  </tr>
                </thead>
                <tbody>
                  {AGING_BUCKETS.map((bucket) => {
                    const row = summary.aging[bucket]
                    const share =
                      summary.outstandingTotal === 0
                        ? 0
                        : Math.round((row.amount / summary.outstandingTotal) * 100)
                    return (
                      <tr key={bucket} className={row.count === 0 ? 'inactive' : undefined}>
                        <td>{AGING_BUCKET_LABELS[bucket]}</td>
                        <td className="amount">{YEN.format(row.amount)} 円</td>
                        <td className="amount">{row.count}</td>
                        <td className="amount">{share} %</td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td>合計</td>
                    <td className="amount">{YEN.format(summary.outstandingTotal)} 円</td>
                    <td className="amount">{summary.outstandingCount}</td>
                    <td className="amount">100 %</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          <section className="panel">
            <h2>取引先ごと</h2>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>取引先</th>
                    <th className="amount">未入金額</th>
                    <th className="amount">件数</th>
                    <th className="amount">うち期日超過</th>
                    <th>いちばん古い期日</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.byPartner.map((partner) => (
                    <tr
                      key={partner.partnerId}
                      className={partner.overdueCount > 0 ? 'row-overdue' : undefined}
                    >
                      <td>{partner.partnerName === '' ? '（宛名なし）' : partner.partnerName}</td>
                      <td className="amount">{YEN.format(partner.outstanding)} 円</td>
                      <td className="amount">{partner.invoiceCount}</td>
                      <td className="amount">
                        {partner.overdueCount === 0 ? (
                          '—'
                        ) : (
                          <>
                            {YEN.format(partner.overdueOutstanding)} 円
                            <div className="warning">{partner.overdueCount} 件</div>
                          </>
                        )}
                      </td>
                      <td>
                        {formatDate(partner.oldestDueDate)}
                        {partner.oldestOverdueDays > 0 && (
                          <div className="warning">{partner.oldestOverdueDays} 日超過</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <h2>請求書ごと（{summary.open.length} 件）</h2>
            <p className="muted">
              支払期日の古い順に並べています。
              催促するかどうかを決めるのに要る 4 つ（請求日・請求先・期日・未入金額）を左に寄せています。
            </p>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>請求日</th>
                    <th>請求先</th>
                    <th>支払期日</th>
                    <th className="amount">未入金額</th>
                    <th>状態</th>
                    <th>件名</th>
                    <th className="amount">請求額</th>
                    <th className="amount">入金済み</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.open.map((row) => {
                    const state = receivableState(row, today)
                    const overdueDays = daysBetween(row.dueDate, today)

                    return (
                      <tr
                        key={row.invoiceId}
                        className={state === 'overdue' ? 'row-overdue' : undefined}
                      >
                        <td>
                          <Link href={`/invoices/${row.invoiceId}`}>{formatDate(row.issueDate)}</Link>
                        </td>
                        <td>{row.partnerName === '' ? '（宛名なし）' : row.partnerName}</td>
                        <td>
                          {formatDate(row.dueDate)}
                          {state === 'overdue' && <div className="warning">{overdueDays} 日超過</div>}
                        </td>
                        <td className="amount">
                          <strong>{YEN.format(row.outstanding)} 円</strong>
                        </td>
                        <td>
                          <span className={`badge tone-${receivableStateTone(state)}`}>
                            {RECEIVABLE_STATE_LABELS[state]}
                          </span>
                        </td>
                        <td>
                          <Link href={`/invoices/${row.invoiceId}`}>{row.subject}</Link>
                        </td>
                        <td className="amount">{YEN.format(row.total)} 円</td>
                        <td className="amount">
                          {row.paidTotal === 0 ? '—' : `${YEN.format(row.paidTotal)} 円`}
                          {row.paymentCount > 1 && (
                            <div className="stat-hint">{row.paymentCount} 回</div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  )
}
