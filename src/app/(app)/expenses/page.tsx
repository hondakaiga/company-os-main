import Link from 'next/link'

import { requireMember } from '@/modules/auth/context'
import { canViewAll } from '@/modules/auth/domain/roles'
import { listCategories } from '@/modules/expenses/categories/repository'
import {
  EXPENSE_STATUS_LABELS,
  isUnsettled,
  PAYMENT_METHOD_LABELS,
  TAX_RATE_LABELS,
} from '@/modules/expenses/domain/expense'
import { getUnsettledTotal, listExpenses } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'

export const metadata = { title: '経費 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function ExpensesPage() {
  const context = await requireMember()

  // 全件を見られるロールは組織全体、member は自分の分だけ。
  // RLS でも同じ絞り込みが効くが、明示しておく。
  const showAll = canViewAll(context.role)

  const [expenses, categories, members, unsettled] = await Promise.all([
    listExpenses(context.organizationId, showAll ? {} : { payerMemberId: context.memberId }),
    listCategories(context.organizationId),
    listMembers(context.organizationId),
    getUnsettledTotal(context.organizationId, context.memberId),
  ])

  const categoryName = new Map(categories.map((category) => [category.id, category.name]))
  const memberName = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail]),
  )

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

      <section className="panel">
        <h2>{showAll ? '組織の経費' : 'あなたの経費'}（{expenses.length} 件）</h2>

        {expenses.length === 0 ? (
          <p className="muted">まだ経費がありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>使用日</th>
                  <th>立替者</th>
                  <th>内容</th>
                  <th>{context.settings.expense_category_enabled ? '勘定科目' : '用途'}</th>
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
                        {flags.length === 0 ? (
                          '—'
                        ) : (
                          <span className="warning">{flags.join(' / ')}</span>
                        )}
                      </td>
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
