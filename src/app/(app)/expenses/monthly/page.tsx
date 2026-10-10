import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { canViewAll } from '@/modules/auth/domain/roles'
import { loadMonthlySummary } from '@/modules/expenses/monthly-summary'
import type { SummaryGroup } from '@/modules/expenses/domain/monthly-summary'
import {
  formatYearMonth,
  parseYearMonth,
  previousYearMonth,
  recentYearMonths,
  yearMonthOfDate,
  type YearMonth,
} from '@/modules/shared/domain/month'

export const metadata = { title: '月次集計 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

/** 選択肢に並べる月数。1 年分あれば前年同月と比べられる。 */
const MONTH_CHOICES = 13

/**
 * 業務日付の「今日」。
 *
 * サーバーの時刻は UTC なので、そのまま使うと日本時間の 9:00 までは前日になる。
 * 月初にアクセスしたときに 1 か月ずれた集計を出さないため、JST に直す。
 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

function Rows({ groups, empty }: { groups: readonly SummaryGroup[]; empty: string }) {
  if (groups.length === 0) {
    return <p className="muted">{empty}</p>
  }

  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>項目</th>
            <th className="amount">金額</th>
            <th className="amount">件数</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <tr key={group.label}>
              <td>{group.label}</td>
              <td className="amount">{YEN.format(group.amount)} 円</td>
              <td className="amount">{group.count} 件</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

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
  const choices = recentYearMonths(thisMonth, MONTH_CHOICES)

  const { from, to, summary } = await loadMonthlySummary(context.organizationId, selected)

  // 呼び名は会社設定で変わる（勘定科目として扱うか、用途として扱うか）
  const categoryRequired = context.settings.expense_category_enabled
  const categoryLabel = categoryRequired ? '勘定科目' : '用途'
  const selectedKey = formatYearMonth(selected)

  return (
    <main>
      <div className="page-head">
        <h1>月次集計</h1>
        <a href={`/expenses/monthly/csv?month=${selectedKey}`} className="button secondary">
          CSV をダウンロード
        </a>
      </div>

      <p className="muted">
        使用日が {from} 〜 {to} の経費を集計しています。下書き・差戻し・却下は含みません。
      </p>

      <nav className="button-row filter-row" aria-label="対象月">
        {choices.map((choice) => {
          const key = formatYearMonth(choice)
          return (
            <Link
              key={key}
              href={`/expenses/monthly?month=${key}`}
              prefetch={false}
              className={key === selectedKey ? 'button' : 'button secondary'}
              aria-current={key === selectedKey ? 'page' : undefined}
            >
              {choice.year}年{choice.month}月
            </Link>
          )
        })}
      </nav>

      <section className="panel">
        <h2>
          {selected.year}年{selected.month}月の合計
        </h2>
        <p className="figure">{YEN.format(summary.total.amount)} 円</p>
        <p className="muted">{summary.total.count} 件</p>
      </section>

      <section className="panel">
        <h2>立替者別（要振込）</h2>
        <p className="figure">{YEN.format(summary.settlement.amount)} 円</p>
        <p className="muted">
          個人立替のみの合計です（{summary.settlement.count} 件）。法人カード・現金は記帳のみで、振込は不要です。
        </p>
        <Rows groups={summary.byPayer} empty="この月に個人立替はありません。" />
      </section>

      <section className="panel">
        <h2>{categoryLabel}別</h2>
        <Rows groups={summary.byCategory} empty="この月の経費はありません。" />
      </section>

      <section className="panel">
        <h2>支払方法別</h2>
        <Rows groups={summary.byPaymentMethod} empty="この月の経費はありません。" />
      </section>

      <section className="panel">
        <h2>税率別</h2>
        <Rows groups={summary.byTaxRate} empty="この月の経費はありません。" />
      </section>

      {/*
        要確認は 0 件でも必ず出す（要件 5-7）。
        「確認したうえで問題なかった」ことを示すためであり、
        0 件のときに非表示にすると、確認したのか見落としたのか区別できない。
      */}
      <section className="panel">
        <h2>要確認</h2>
        <ul>
          {categoryRequired && (
            <li>勘定科目が「わからない」: {summary.review.unknownCategory} 件</li>
          )}
          <li>税率が「不明」: {summary.review.unknownTaxRate} 件</li>
          <li>領収書「なし」: {summary.review.noReceipt} 件</li>
        </ul>
        {summary.review.unknownCategory + summary.review.unknownTaxRate + summary.review.noReceipt >
        0 ? (
          <p className="hint warning">
            放置すると消費税の申告に影響します。承認前のものは差し戻して本人に直してもらい、承認後のものは会計ソフトへ転記するときに正しい分類・税率で記帳してください。
          </p>
        ) : (
          <p className="muted">この月に要確認の経費はありません。</p>
        )}
        <div className="button-row">
          <Link href="/expenses" className="button secondary" prefetch={false}>
            経費一覧へ
          </Link>
        </div>
      </section>
    </main>
  )
}
