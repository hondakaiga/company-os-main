import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listCategories } from '@/modules/expenses/categories/repository'
import { PAYMENT_METHOD_LABELS, TAX_RATE_LABELS } from '@/modules/expenses/domain/expense'
import { isReceiptMissing } from '@/modules/expenses/domain/transport'
import { getExpense, listExpenses } from '@/modules/expenses/repository'
import { formatDate, formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { listMembers } from '@/modules/members/repository'

import { canChangeCategory } from '@/modules/approvals/domain/category-change'
import { describeBulkResult, pickBulkTransportApprovals, summarizeByPayer } from '@/modules/approvals/domain/bulk'
import { describeDecisionSuccess, isApprovalAction } from '@/modules/approvals/domain/decision'

import { BulkTransportForm } from './bulk-transport-form'
import { CategoryChangeForm } from './category-change-form'
import { DecisionForm } from './decision-form'

export const metadata = { title: '承認待ち' }

const YEN = new Intl.NumberFormat('ja-JP')

/** 数字だけの問い合わせの値を読む（結果の表示に使うだけなので、読めなければ無視する） */
function count(value: string | undefined): number | null {
  return value !== undefined && /^\d{1,12}$/.test(value) ? Number(value) : null
}

export default async function ApprovalsPage({
  searchParams,
}: {
  /**
   * 処理の直後だけ付く。
   *   decided / as … 1 件を承認・差戻し・却下した（経費の ID と、した操作）
   *   bulk / amount / failed … 交通費をまとめて承認した（件数・合計・承認できなかった件数）
   */
  searchParams: Promise<{ decided?: string; as?: string; bulk?: string; amount?: string; failed?: string }>
}) {
  const query = await searchParams
  const context = await requireMember()
  if (!can(context.access, 'expense.approve')) redirect('/settings/no-permission')

  const decidedId = query.decided !== undefined && /^[0-9a-f-]{36}$/.test(query.decided) ? query.decided : null

  const [pending, categories, members, decided] = await Promise.all([
    // 交通費は出勤日ごとに 1 件ずつ届くため、既定の 100 件では足りない
    listExpenses(context.organizationId, { status: 'submitted', limit: 1000 }),
    listCategories(context.organizationId),
    listMembers(context.organizationId),
    decidedId === null ? Promise.resolve(null) : getExpense(context.organizationId, decidedId),
  ])

  const categoryById = new Map(categories.map((category) => [category.id, category]))
  const memberById = new Map(members.map((member) => [member.id, member]))

  // 勘定科目を直すときに選べるもの（有効なものだけ）
  const categoryOptions = categories
    .filter((category) => category.isActive)
    .map((category) => ({ id: category.id, name: category.name }))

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

  // 直前の処理の結果（処理した経費は一覧から消えるので、ここで知らせる）
  const decision = query.as
  const doneMessage =
    decided !== null && decision !== undefined && isApprovalAction(decision)
      ? describeDecisionSuccess(decision, decided.amount, memberName(decided.payerMemberId))
      : count(query.bulk) !== null
        ? describeBulkResult({
            approved: count(query.bulk) ?? 0,
            approvedAmount: count(query.amount) ?? 0,
            failed: count(query.failed) ?? 0,
          })
        : null

  return (
    <main>
      <div className="page-head">
        <h1>承認待ち</h1>
        {/* 件数と合計は見出しの横に 1 行で出す（専用の枠を作ると、数字だけの大きな空白ができる） */}
        <p className="approval-summary">
          <span>{pending.length} 件</span>
          <span>
            合計 <strong>{YEN.format(total)}</strong> 円
          </span>
        </p>
      </div>

      {doneMessage !== null && (
        <div className="notice success" role="status">
          <p style={{ margin: 0 }}>{doneMessage}</p>
          {decided !== null && (
            <p style={{ margin: '6px 0 0' }}>
              <Link href={`/expenses/${decided.id}`}>処理した経費を見る</Link>
              {pending.length > 0 ? `（残りの承認待ちは ${pending.length} 件です）` : '（承認待ちはもうありません）'}
            </p>
          )}
        </div>
      )}

      {bulkTransport.length > 0 && (
        <section className="panel">
          <h2>交通費をまとめて承認</h2>
          <p className="muted">
            交通費は出勤日ごとに 1 件ずつ届きます。立替者ごとの件数と合計を確かめて、まとめて承認できます。
            気になるものは、先に下の一覧から 1 件ずつ差し戻してください。
          </p>
          {bulkTransport.some((expense) => (expense.note ?? '') !== '') && (
            <p className="notice">
              備考（いつもと違う日の事情）が書かれた交通費が{' '}
              {bulkTransport.filter((expense) => (expense.note ?? '') !== '').length} 件あります。下の一覧の「備考」を確かめてから承認してください。
            </p>
          )}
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

          // 「わからない」などで申請された勘定科目を、承認する側がその場で直せる（2026-12-03）
          const categoryEditable = canChangeCategory({
            canApprove: true,
            status: expense.status,
            isTransport: expense.isTransport,
            isSelf,
            allowSelfApproval: context.settings.allow_self_approval,
          })

          return (
            <article className="approval" key={expense.id}>
              {/* 誰の・何の・いくら。金額は名前と同じ行の右端に置き、行の見出しとして読ませる */}
              <header className="approval-head">
                <div className="approval-who">
                  <span className="approval-payer">
                    {payerName}
                    {isSelf && <span className="badge">自分</span>}
                    {expense.isTransport && <span className="badge">交通費</span>}
                  </span>
                  <Link className="approval-title" href={`/expenses/${expense.id}`}>
                    {expense.description}
                  </Link>
                </div>
                <p className="approval-amount">
                  {YEN.format(expense.amount)}
                  <span className="approval-yen">円</span>
                </p>
              </header>

              <dl className="approval-facts">
                <div>
                  <dt>使用日</dt>
                  <dd>{formatDate(expense.usedOn)}</dd>
                </div>
                {expense.note !== null && expense.note !== '' && (
                  <div className="approval-note">
                    <dt>備考</dt>
                    <dd>{expense.note}</dd>
                  </div>
                )}
                {categoryEditable ? (
                  <CategoryChangeForm
                    label="勘定科目"
                    expenseId={expense.id}
                    currentCategoryId={expense.categoryId}
                    currentName={category?.name ?? '—'}
                    categories={categoryOptions}
                  />
                ) : (
                  <div>
                    <dt>勘定科目</dt>
                    <dd>{category?.name ?? '—'}</dd>
                  </div>
                )}
                <div>
                  <dt>支払方法</dt>
                  <dd>
                    {PAYMENT_METHOD_LABELS[expense.paymentMethod]}（{TAX_RATE_LABELS[expense.taxRateType]}）
                  </dd>
                </div>
                <div>
                  <dt>申請</dt>
                  <dd>{formatJstDateTime(expense.submittedAt)}</dd>
                </div>
              </dl>

              {flags.length > 0 && (
                <ul className="approval-flags" aria-label="要確認">
                  {flags.map((flag) => (
                    <li key={flag}>要確認: {flag}</li>
                  ))}
                </ul>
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
                  detailHref={`/expenses/${expense.id}`}
                />
              )}
            </article>
          )
        })
      )}
    </main>
  )
}
