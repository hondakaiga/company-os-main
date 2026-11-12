import { redirect } from 'next/navigation'
import Link from 'next/link'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { formatDate } from '@/modules/invoices/domain/invoice'
import {
  dueState,
  RECEIVED_STATUS_LABELS,
  receivedStatusTone,
  SOURCE_LABELS,
  type ReceivedInvoiceStatus,
} from '@/modules/received-invoices/domain/received-invoice'
import { listReceivedInvoices } from '@/modules/received-invoices/repository'
import {
  monthTimestampRange,
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

export const metadata = { title: '受領請求書' }

const YEN = new Intl.NumberFormat('ja-JP')

interface Tab {
  key: string
  label: string
  status: ReceivedInvoiceStatus | 'open' | 'dismissed' | undefined
  /** 管理者だけに見せるタブ。 */
  adminOnly?: boolean
  /** 済んだものを並べるタブは受け取った月ごとに出す（使うほど長くなるため） */
  byMonth?: boolean
}

const TABS: Tab[] = [
  { key: 'open', label: '未払い（要対応）', status: 'open' },
  { key: 'unconfirmed', label: '未確認', status: 'unconfirmed' },
  { key: 'paid', label: '支払済', status: 'paid', byMonth: true },
  { key: 'all', label: 'すべて', status: undefined, byMonth: true },
  // 請求書ではなかったメール。
  // 普段の一覧（上の 4 つ）には一切出さない。間違えて外したときに戻せるよう、
  // 管理者の画面にだけ残す。
  { key: 'dismissed', label: '対象外', status: 'dismissed', adminOnly: true, byMonth: true },
]

export default async function ReceivedInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; month?: string }>
}) {
  const { tab, month } = await searchParams
  const context = await requireMember()
  // 会社設定で請求書を止めているときは開かない（2026-11-12）
  if (!context.settings.invoice_enabled) redirect('/settings/no-permission')

  // 受け取った請求書は、登録する人（自分が登録した分）か、確認・支払済にする人だけ（048。DB の RLS も同じ）
  if (!can(context.access, 'received_invoice.create') && !can(context.access, 'received_invoice.manage')) {
    return (
      <main>
        <h1>受け取った請求書</h1>
        <p className="notice">この画面を見る権限がありません。受け取った請求書を扱う場合は、オーナーに役職を付けてもらってください。</p>
      </main>
    )
  }

  const canManage = can(context.access, 'received_invoice.manage')
  const visibleTabs = TABS.filter((item) => item.adminOnly !== true || canManage)

  const active = visibleTabs.find((item) => item.key === tab) ?? visibleTabs[0]!
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const bounds = monthTimestampRange(selected)

  const rows = await listReceivedInvoices(context.organizationId, {
    ...(active.status !== undefined ? { status: active.status } : {}),
    ...(active.byMonth === true
      ? { receivedFrom: bounds.from, receivedBefore: bounds.before }
      : {}),
  })

  const today = todayInJst()
  const overdue = rows.filter((row) => dueState(row.status, row.dueDate, today) === 'overdue').length
  const dueSoon = rows.filter((row) => dueState(row.status, row.dueDate, today) === 'due_soon').length
  const unconfirmed = rows.filter((row) => row.status === 'unconfirmed').length

  const inbound = context.settings.inbound_address

  return (
    <main>
      <div className="page-head">
        <h1>受領請求書</h1>
        {can(context.access, 'received_invoice.create') && (
          <Link href="/received-invoices/new" className="button">
            請求書を登録
          </Link>
        )}
      </div>

      <p className="muted">
        取引先から届いた請求書です。
        {inbound !== null ? (
          <>
            メールで届いた請求書は <strong>{inbound}</strong> に転送すると自動で登録されます。
          </>
        ) : (
          <>メール転送の受け取りアドレスは、会社設定 → メールで設定できます。</>
        )}
        郵送・手渡しの請求書は「請求書を登録」から PDF・写真を登録してください。
        AI の読み取り結果は下書きです。{canManage ? '内容を確かめてから「確認済にする」を押してください。' : '管理者が確認します。'}
      </p>

      <p className="muted">
        添付ファイルのないメール（広告・連絡など）は取り込まれません。
        PDF 以外の添付（Excel など）は、中身を読み取れないため「要確認」として並びます。
        請求書でないものを受け取ってしまったときは、開いて「対象外にする」を押すと一覧から外れます。
      </p>

      {(overdue > 0 || dueSoon > 0 || unconfirmed > 0) && (
        <div className="notice error" role="status">
          {overdue > 0 && <p style={{ margin: 0 }}>支払期日を過ぎた未払いの請求書が <strong>{overdue} 件</strong>あります。</p>}
          {dueSoon > 0 && <p style={{ margin: 0 }}>7 日以内に支払期日が来る請求書が <strong>{dueSoon} 件</strong>あります。</p>}
          {unconfirmed > 0 && <p style={{ margin: 0 }}>まだ確認していない請求書が <strong>{unconfirmed} 件</strong>あります。</p>}
        </div>
      )}

      <nav className="button-row filter-row" aria-label="絞り込み">
        {visibleTabs.map((item) => (
          <Link
            key={item.key}
            href={`/received-invoices?tab=${item.key}`}
            className={item.key === active.key ? 'button' : 'button secondary'}
            aria-current={item.key === active.key ? 'page' : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {active.byMonth === true && (
        <MonthSwitch
          selected={selected}
          latest={thisMonth}
          hrefFor={(yearMonth) => `/received-invoices?tab=${active.key}&month=${yearMonth}`}
        />
      )}

      <section className="panel">
        <h2>
          {active.label}（{rows.length} 件）
        </h2>
        {active.byMonth === true && (
          <p className="muted">
            {selected.year}年{selected.month}月 に受け取った請求書です。
          </p>
        )}

        {rows.length === 0 ? (
          <p className="muted">該当する請求書はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>受領日</th>
                  <th>発行元</th>
                  <th>請求書番号</th>
                  <th className="amount">金額（税込）</th>
                  <th>支払期日</th>
                  <th>状態</th>
                  <th>経路</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const due = dueState(row.status, row.dueDate, today)
                  // 行の左端の色で、一覧を眺めただけで「手を付けていないもの」が分かるようにする
                  const rowClass =
                    due === 'overdue'
                      ? 'row-overdue'
                      : row.status === 'unconfirmed' && row.dismissedAt === null
                        ? 'row-unconfirmed'
                        : undefined
                  return (
                    <tr key={row.id} className={rowClass}>
                      <td>
                        <Link href={`/received-invoices/${row.id}`}>{formatDate(row.receivedAt.slice(0, 10))}</Link>
                      </td>
                      <td>
                        {row.partnerName ?? row.issuerName ?? <span className="muted">（未入力）</span>}
                        {row.subject !== null && <div className="muted">{row.subject}</div>}
                      </td>
                      <td>{row.invoiceNumber ?? '—'}</td>
                      <td className="amount">{row.amount === null ? '—' : `${YEN.format(row.amount)}円`}</td>
                      <td>
                        {row.dueDate === null ? '—' : formatDate(row.dueDate)}
                        {due === 'overdue' && <div className="warning">期日超過</div>}
                        {due === 'due_soon' && <div className="warning">まもなく期日</div>}
                      </td>
                      <td>
                        {row.dismissedAt !== null ? (
                          <>
                            <span className="badge">対象外</span>
                            {row.dismissReason !== null && <div className="muted">{row.dismissReason}</div>}
                          </>
                        ) : (
                          <>
                            <span className={`badge tone-${receivedStatusTone(row.status)}`}>
                              {RECEIVED_STATUS_LABELS[row.status]}
                            </span>
                            {row.intakeIssue !== null && <div className="warning">要確認</div>}
                          </>
                        )}
                      </td>
                      <td>{SOURCE_LABELS[row.source] ?? row.source}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  )
}
