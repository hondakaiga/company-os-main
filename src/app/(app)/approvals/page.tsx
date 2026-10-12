import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listCategories } from '@/modules/expenses/categories/repository'
import { PAYMENT_METHOD_LABELS, TAX_RATE_LABELS } from '@/modules/expenses/domain/expense'
import { isReceiptMissing } from '@/modules/expenses/domain/transport'
import { listExpenses } from '@/modules/expenses/repository'
import { formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { listMembers } from '@/modules/members/repository'

import { pickBulkTransportApprovals, summarizeByPayer } from '@/modules/approvals/domain/bulk'

import { BulkTransportForm } from './bulk-transport-form'
import { DecisionForm } from './decision-form'

export const metadata = { title: '承認待ち | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function ApprovalsPage() {
  const context = await requireMember()
  if (!can(context.role, 'expense.approve')) redirect('/settings/no-permission')

  const [pending, categories, members] = await Promise.all([
    // 交通費は出勤日ごとに 1 件ずつ届くため、既定の 100 件では足りない
    listExpenses(context.organizationId, { status: 'submitted', limit: 1000 }),
    listCategories(context.organizationId),
    listMembers(context.organizationId),
  ])

  const categoryById = new Map(categories.map((category) => [category.id, category]))
  const memberById = new Map(members.map((member) => [member.id, member]))

  const total = pending.reduce((sum, expense) => sum + expense.amount, 0)

  const memberName = (memberId: string | null): string => {
    const member = memberId === null ? undefined : memberById.get(memberId)
    return member?.displayName ?? member?.invitedEmail ?? '不明'
  }

  // まとめて承認できる交通費（自己承認が許されていなければ自分の分は外す）
  const bulkTransport = pickBulkTransportApprovals(
    pending,
    null,
    context.memberId,
    context.settings.allow_self_approval,
  )
  const bulkTotal = bulkTransport.reduce((sum, expense) => sum + expense.amount, 0)

  return (
    <main>
      <h1>承認待ち</h1>

      <section className="panel">
        <h2>承認待ちの合計</h2>
        <p className="figure">{YEN.format(total)} 円</p>
        <p className="muted">{pending.length} 件</p>
      </section>

      {bulkTransport.length > 0 && (
        <section className="panel">
          <h2>交通費をまとめて承認</h2>
          <p className="muted">
            交通費は出勤日ごとに 1 件ずつ届きます。立替者ごとの件数と合計を確かめて、まとめて承認できます。
            気になるものは、先に下の一覧から 1 件ずつ差し戻してください。
          </p>
          <BulkTransportForm
            expenseIds={bulkTransport.map((expense) => expense.id)}
            total={bulkTotal}
            payers={summarizeByPayer(bulkTransport).map((payer) => ({
              name: memberName(payer.payerMemberId),
              count: payer.count,
              amount: payer.amount,
            }))}
          />
        </section>
      )}

      {pending.length === 0 ? (
        <section className="panel">
          <p className="muted">承認待ちの経費はありません。</p>
        </section>
      ) : (
        pending.map((expense) => {
          const category = categoryById.get(expense.categoryId)
          const payer =
            expense.payerMemberId !== null ? memberById.get(expense.payerMemberId) : undefined
          const payerName =
            payer?.displayName ?? payer?.invitedEmail ?? expense.payerNameOther ?? '不明'

          const flags: string[] = []
          if (expense.taxRateType === 'unknown') flags.push('税率が「不明」')
          if (category?.isUnknown === true) flags.push('勘定科目が「わからない」')
          // 交通費は領収書なしが普通なので要確認にしない（30,000 円を超える日を除く）
          if (isReceiptMissing(expense)) flags.push('領収書「なし」')

          const isSelf = expense.payerMemberId === context.memberId

          return (
            <section className="panel" key={expense.id}>
              <div className="page-head">
                <h2>
                  <Link href={`/expenses/${expense.id}`}>{expense.description}</Link>
                </h2>
                <strong className="figure-inline">{YEN.format(expense.amount)} 円</strong>
              </div>

              <dl className="kv">
                <dt>立替者</dt>
                <dd>
                  {payerName}
                  {isSelf && <span className="badge">自分</span>}
                </dd>

                <dt>使用日</dt>
                <dd>{expense.usedOn ?? '—'}</dd>

                <dt>勘定科目</dt>
                <dd>{category?.name ?? '—'}</dd>

                <dt>支払方法</dt>
                <dd>
                  {PAYMENT_METHOD_LABELS[expense.paymentMethod]} /{' '}
                  {TAX_RATE_LABELS[expense.taxRateType]}
                </dd>

                <dt>申請日時</dt>
                <dd>{formatJstDateTime(expense.submittedAt)}</dd>
              </dl>

              {flags.length > 0 && (
                <p className="notice">
                  <strong>要確認:</strong> {flags.join(' / ')}
                </p>
              )}

              {isSelf && !context.settings.allow_self_approval ? (
                <p className="notice">
                  自分が立て替えた経費は承認できません。他の管理者に依頼してください。
                </p>
              ) : (
                <DecisionForm
                  expenseId={expense.id}
                  payerName={payerName}
                  amount={expense.amount}
                  compact
                />
              )}

              <p className="muted">
                <Link href={`/expenses/${expense.id}`}>詳細と領収書を確認する</Link>
              </p>
            </section>
          )
        })
      )}
    </main>
  )
}
