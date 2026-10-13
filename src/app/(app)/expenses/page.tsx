import Link from 'next/link'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { canViewAll } from '@/modules/auth/domain/roles'
import { listCategories, type ExpenseCategory } from '@/modules/expenses/categories/repository'
import {
  EXPENSE_STATUS_LABELS,
  isUnsettled,
  PAYMENT_METHOD_LABELS,
  TAX_RATE_LABELS,
} from '@/modules/expenses/domain/expense'
import { getUnsettledTotal, listExpenses, type Expense } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import {
  monthRange,
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

export const metadata = { title: '経費 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 経費の一覧。
 *
 * 【月ごとに出す】（2026-10-13 利用者の指示「不要な表示は日付に関わらず出さない」）
 *   新しい順に 100 件で区切っていたため、交通費が毎日届くと 1 か月分も収まらず、
 *   古い分が黙って見えなくなっていた。使用日の月ごとに全件を出し、‹ › で前後の月へ移る。
 *
 * 【本人が直して出すもの（下書き・差戻し）は月に関わらず上に出す】
 *   対応が必要なものは、月を切り替えないと見つからない場所に置かない。
 */
export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>
}) {
  const { month } = await searchParams
  const context = await requireMember()

  // 全件を見られるロールは組織全体、member は自分の分だけ。
  // RLS でも同じ絞り込みが効くが、明示しておく。
  const showAll = canViewAll(context.role)

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const range = monthRange(selected)

  const [monthly, ownTodo, categories, members, unsettled] = await Promise.all([
    listExpenses(context.organizationId, {
      ...(showAll ? {} : { payerMemberId: context.memberId }),
      usedFrom: range.from,
      usedTo: range.to,
      limit: 2000,
    }),
    listExpenses(context.organizationId, {
      payerMemberId: context.memberId,
      statuses: ['draft', 'returned'],
      limit: 500,
    }),
    listCategories(context.organizationId),
    listMembers(context.organizationId),
    getUnsettledTotal(context.organizationId, context.memberId),
  ])

  // 上の「直して出すもの」に出した分は、月の一覧で重ねて出さない
  const todoIds = new Set(ownTodo.map((expense) => expense.id))
  const expenses = monthly.filter((expense) => !todoIds.has(expense.id))
  const monthTotal = expenses.reduce((sum, expense) => sum + expense.amount, 0)

  const memberName = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail]),
  )
  const categoryLabel = context.settings.expense_category_enabled ? '勘定科目' : '用途'

  return (
    <main>
      <div className="page-head">
        <h1>経費</h1>
        <Link href="/expenses/new" className="button">
          経費を申請
        </Link>
      </div>

      {/* 本人の未精算額（要件 5-6：社員本人も自分の未精算額を確認できる） */}
      <section className="panel">
        <h2>あなたの未精算額</h2>
        <p className="figure">{YEN.format(unsettled.amount)} 円</p>
        <p className="muted">
          承認済みだが、まだ会社から返金されていない立替の合計です（{unsettled.count} 件）。
        </p>
      </section>

      {ownTodo.length > 0 && (
        <section className="panel">
          <h2>直して出すもの（{ownTodo.length} 件）</h2>
          <p className="muted">下書きと差し戻された経費です。月に関わらずここに出ます。</p>
          <ExpenseTable
            expenses={ownTodo}
            categories={categories}
            memberName={memberName}
            categoryLabel={categoryLabel}
          />
        </section>
      )}

      <MonthSwitch
        selected={selected}
        latest={thisMonth}
        hrefFor={(yearMonth) => `/expenses?month=${yearMonth}`}
      />

      <section className="panel">
        <div className="section-head">
          <h2>
            {showAll ? '組織の経費' : 'あなたの経費'}（{expenses.length} 件）
          </h2>
          {expenses.length > 0 && <span className="muted">合計 {YEN.format(monthTotal)} 円</span>}
        </div>
        <p className="muted">使用日が {selected.year}年{selected.month}月 の経費です。</p>

        {expenses.length === 0 ? (
          <p className="muted">この月の経費はありません。</p>
        ) : (
          <ExpenseTable
            expenses={expenses}
            categories={categories}
            memberName={memberName}
            categoryLabel={categoryLabel}
          />
        )}
      </section>
    </main>
  )
}

function ExpenseTable({
  expenses,
  categories,
  memberName,
  categoryLabel,
}: {
  expenses: readonly Expense[]
  categories: readonly ExpenseCategory[]
  memberName: ReadonlyMap<string, string>
  categoryLabel: string
}) {
  const categoryName = new Map(categories.map((category) => [category.id, category.name]))

  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>使用日</th>
            <th>立替者</th>
            <th>内容</th>
            <th>{categoryLabel}</th>
            <th className="amount">金額</th>
            <th>支払方法</th>
            <th>状態</th>
            <th>要確認</th>
          </tr>
        </thead>
        <tbody>
          {expenses.map((expense) => {
            const category = categories.find((item) => item.id === expense.categoryId)
            const flags: string[] = []
            if (expense.taxRateType === 'unknown') flags.push('税率不明')
            if (category?.isUnknown === true) flags.push('科目不明')
            if (!expense.hasReceipt) flags.push('領収書なし')

            return (
              <tr key={expense.id}>
                <td>{expense.usedOn ?? '—'}</td>
                <td className="person">
                  {expense.payerMemberId !== null
                    ? (memberName.get(expense.payerMemberId) ?? '—')
                    : `${expense.payerNameOther ?? '—'}（その他）`}
                </td>
                <td>
                  <Link href={`/expenses/${expense.id}`}>{expense.description}</Link>
                </td>
                <td>{categoryName.get(expense.categoryId) ?? '—'}</td>
                <td className="amount">{YEN.format(expense.amount)}</td>
                <td>
                  {PAYMENT_METHOD_LABELS[expense.paymentMethod]}
                  <div className="muted">{TAX_RATE_LABELS[expense.taxRateType]}</div>
                </td>
                <td>
                  <span className="badge">{EXPENSE_STATUS_LABELS[expense.status]}</span>
                  {isUnsettled(expense.status, expense.paymentMethod) && (
                    <div className="warning">返金待ち</div>
                  )}
                </td>
                <td>
                  {flags.length === 0 ? '—' : <span className="warning">{flags.join(' / ')}</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
