import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { canViewAll } from '@/modules/auth/domain/roles'
import { EXPENSE_STATUS_LABELS } from '@/modules/expenses/domain/expense'
import type { SummaryGroup } from '@/modules/expenses/domain/monthly-summary'
import { groupTransportByPerson } from '@/modules/expenses/domain/transport'
import { loadMonthlySummary } from '@/modules/expenses/monthly-summary'
import { listTransportDetails } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import {
  formatYearMonth,
  monthRange,
  nextYearMonth,
  parseYearMonth,
  previousYearMonth,
  yearMonthOfDate,
  type YearMonth,
} from '@/modules/shared/domain/month'

export const metadata = { title: '月次集計 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 業務日付の「今日」。
 *
 * サーバーの時刻は UTC なので、そのまま使うと日本時間の 9:00 までは前日になる。
 * 月初にアクセスしたときに 1 か月ずれた集計を出さないため、JST に直す。
 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

const WEEKDAY = ['日', '月', '火', '水', '木', '金', '土']

/** 2026-10-11 → 10/11（日） */
function shortDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const weekday = WEEKDAY[new Date(Date.UTC(year ?? 2000, (month ?? 1) - 1, day ?? 1)).getUTCDay()]
  return `${month}/${day}（${weekday}）`
}

/** 項目・金額・件数の短い一覧。表にすると列見出しの分だけ縦に長くなるため、1 行 1 項目にする。 */
function Breakdown({ groups, empty }: { groups: readonly SummaryGroup[]; empty: string }) {
  if (groups.length === 0) return <p className="muted">{empty}</p>
  return (
    <ul className="breakdown">
      {groups.map((group) => (
        <li key={group.label}>
          <span className="breakdown-label">{group.label}</span>
          <span className="breakdown-count">{group.count} 件</span>
          <span className="breakdown-amount">{YEN.format(group.amount)} 円</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * 月次集計（月末に見る画面）。
 *
 * 【読む順に上から】
 *   ① 月の切り替え（前月・翌月）
 *   ② 4 つの数字（経費の合計・要振込・交通費・要確認）を 1 枠に横並び
 *   ③ 交通費を社員ごとに。開くと日付・現場・区間・金額・状態が並ぶ（月末の確認がここで済む）
 *   ④ 立替者別・用途別・支払方法別・税率別を 2 列に
 */
export default async function MonthlySummaryPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>
}) {
  const { month } = await searchParams
  const context = await requireMember()

  // 会社全体の金額を並べる画面なので、全件を見られるロールに限る。
  // 申請者（member）は自分の経費一覧と未精算額を /expenses で確認する。
  if (!canViewAll(context.role)) redirect('/settings/no-permission')

  const today = todayInJst()
  const thisMonth: YearMonth = yearMonthOfDate(today) ?? { year: 2000, month: 1 }

  // 既定は前月。締まった月を見るのが目的なので、今月を初期表示にしない。
  const selected = parseYearMonth(month) ?? previousYearMonth(thisMonth)
  const selectedKey = formatYearMonth(selected)
  const previous = previousYearMonth(selected)
  const next = nextYearMonth(selected)
  const canGoNext = formatYearMonth(next) <= formatYearMonth(thisMonth)

  const [{ from, to, summary }, transportRows, members] = await Promise.all([
    loadMonthlySummary(context.organizationId, selected),
    listTransportDetails(context.organizationId, monthRange(selected)),
    listMembers(context.organizationId),
  ])

  const nameOf = (memberId: string | null): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayName ?? member?.invitedEmail ?? '（不明）'
  }

  const transport = groupTransportByPerson(transportRows)
  const transportTotal = transport.reduce((sum, person) => sum + person.total, 0)
  const transportDays = transport.reduce((sum, person) => sum + person.days, 0)

  // 呼び名は会社設定で変わる（勘定科目として扱うか、用途として扱うか）
  const categoryRequired = context.settings.expense_category_enabled
  const categoryLabel = categoryRequired ? '勘定科目' : '用途'
  const reviewCount =
    (categoryRequired ? summary.review.unknownCategory : 0) +
    summary.review.unknownTaxRate +
    summary.review.noReceipt

  return (
    <main>
      <div className="page-head">
        <h1>月次集計</h1>
        <a href={`/expenses/monthly/csv?month=${selectedKey}`} className="button secondary">
          CSV をダウンロード
        </a>
      </div>

      <nav className="month-switch" aria-label="対象月">
        <Link href={`/expenses/monthly?month=${formatYearMonth(previous)}`} prefetch={false}>
          ‹ {previous.month}月
        </Link>
        <strong>
          {selected.year}年{selected.month}月
        </strong>
        {canGoNext ? (
          <Link href={`/expenses/monthly?month=${formatYearMonth(next)}`} prefetch={false}>
            {next.month}月 ›
          </Link>
        ) : (
          <span aria-hidden="true" />
        )}
      </nav>
      <p className="muted month-note">
        使用日が {from.replaceAll('-', '/')} 〜 {to.replaceAll('-', '/')}{' '}
        の経費です。下書き・差戻し・却下は含みません。
      </p>

      {/* ── 4 つの数字 ───────────────────────────────────── */}
      <section className="panel summary-strip" aria-label="この月の数字">
        <div>
          <span className="summary-label">経費の合計</span>
          <span className="summary-value">
            {YEN.format(summary.total.amount)}
            <small>円</small>
          </span>
          <span className="summary-sub">{summary.total.count} 件</span>
        </div>
        <div>
          <span className="summary-label">要振込（個人立替）</span>
          <span className="summary-value">
            {YEN.format(summary.settlement.amount)}
            <small>円</small>
          </span>
          <span className="summary-sub">{summary.settlement.count} 件</span>
        </div>
        <div>
          <span className="summary-label">交通費</span>
          <span className="summary-value">
            {YEN.format(transportTotal)}
            <small>円</small>
          </span>
          <span className="summary-sub">
            {transport.length} 人、{transportDays} 日分
          </span>
        </div>
        <div className={reviewCount > 0 ? 'is-attention' : undefined}>
          <span className="summary-label">要確認</span>
          <span className="summary-value">
            {reviewCount}
            <small>件</small>
          </span>
          <span className="summary-sub">{reviewCount > 0 ? '下で内訳を確認' : 'ありません'}</span>
        </div>
      </section>

      {/* ── 交通費（社員別） ────────────────────────────── */}
      <section className="panel">
        <div className="section-head">
          <h2>交通費（社員別）</h2>
          <span className="muted">開くと日ごとの現場・区間が出ます</span>
        </div>

        {transport.length === 0 ? (
          <p className="muted">この月の交通費はありません。</p>
        ) : (
          <div className="transport-people">
            {transport.map((person) => (
              <details key={person.payerMemberId ?? 'unknown'} className="transport-person">
                <summary>
                  <span className="transport-chevron" aria-hidden="true" />
                  <span className="transport-name">{nameOf(person.payerMemberId)}</span>
                  {person.missingRoute > 0 && (
                    <span className="transport-flag">区間なし {person.missingRoute} 日</span>
                  )}
                  <span className="transport-days">{person.days} 日</span>
                  <span className="transport-total">{YEN.format(person.total)} 円</span>
                </summary>
                <ol className="transport-days-list">
                  {person.rows.map((row) => (
                    <li key={row.usedOn}>
                      <span className="transport-date">{shortDate(row.usedOn)}</span>
                      <span className="transport-place">
                        {row.place}
                        <span
                          className={
                            row.route === null || row.route === ''
                              ? 'transport-route is-missing'
                              : 'transport-route'
                          }
                        >
                          {row.route === null || row.route === '' ? '区間なし' : row.route}
                        </span>
                      </span>
                      <span className="transport-status">{EXPENSE_STATUS_LABELS[row.status]}</span>
                      <span className="transport-amount">{YEN.format(row.amount)} 円</span>
                    </li>
                  ))}
                </ol>
              </details>
            ))}
          </div>
        )}
      </section>

      {/* ── 内訳 ──────────────────────────────────────── */}
      <div className="breakdown-grid">
        <section className="panel">
          <h2>立替者別（要振込）</h2>
          <p className="muted">
            個人立替だけです。法人カード・現金は記帳のみで、振込は要りません。
          </p>
          <Breakdown groups={summary.byPayer} empty="この月に個人立替はありません。" />
        </section>

        <section className="panel">
          <h2>{categoryLabel}別</h2>
          <Breakdown groups={summary.byCategory} empty="この月の経費はありません。" />
        </section>

        <section className="panel">
          <h2>支払方法別</h2>
          <Breakdown groups={summary.byPaymentMethod} empty="この月の経費はありません。" />
        </section>

        <section className="panel">
          <h2>税率別</h2>
          <Breakdown groups={summary.byTaxRate} empty="この月の経費はありません。" />
        </section>
      </div>

      {/*
        要確認は 0 件でも必ず出す（要件 5-7）。
        「確認したうえで問題なかった」ことを示すためであり、
        0 件のときに非表示にすると、確認したのか見落としたのか区別できない。
      */}
      <section className="panel">
        <h2>要確認</h2>
        <ul className="breakdown">
          {categoryRequired && (
            <li>
              <span className="breakdown-label">勘定科目が「わからない」</span>
              <span className="breakdown-amount">{summary.review.unknownCategory} 件</span>
            </li>
          )}
          <li>
            <span className="breakdown-label">税率が「不明」</span>
            <span className="breakdown-amount">{summary.review.unknownTaxRate} 件</span>
          </li>
          <li>
            <span className="breakdown-label">領収書「なし」（交通費を除く）</span>
            <span className="breakdown-amount">{summary.review.noReceipt} 件</span>
          </li>
        </ul>
        {reviewCount > 0 ? (
          <p className="hint warning">
            放置すると消費税の申告に影響します。承認前のものは差し戻して本人に直してもらい、承認後のものは会計ソフトへ転記するときに正しい分類・税率で記帳してください。
          </p>
        ) : (
          <p className="muted">この月に要確認の経費はありません。</p>
        )}
        <p>
          <Link href="/expenses" prefetch={false}>
            経費の一覧へ
          </Link>
        </p>
      </section>
    </main>
  )
}
