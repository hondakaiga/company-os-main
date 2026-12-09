import Link from 'next/link'
import { notFound } from 'next/navigation'

import { CategoryChangeForm } from '@/app/(app)/approvals/category-change-form'
import { DecisionForm } from '@/app/(app)/approvals/decision-form'
import { Form } from '@/components/form'
import { listApprovals } from '@/modules/approvals/repository'
import { canChangeCategory } from '@/modules/approvals/domain/category-change'
import { APPROVAL_ACTION_LABELS } from '@/modules/approvals/domain/decision'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { submitExistingExpense } from '@/modules/expenses/actions'
import { listCategories } from '@/modules/expenses/categories/repository'
import { isReceiptMissing } from '@/modules/expenses/domain/transport'
import {
  EXPENSE_STATUS_LABELS,
  isEditableByPayer,
  isSettleable,
  isUnsettled,
  PAYMENT_METHOD_LABELS,
  TAX_RATE_LABELS,
} from '@/modules/expenses/domain/expense'
import { getExpense, listReceipts } from '@/modules/expenses/repository'
import { getViewUrl } from '@/modules/files/upload'
import { formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { listMembers } from '@/modules/members/repository'
import { listPartners } from '@/modules/partners/repository'

export const metadata = { title: '経費の詳細' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function ExpenseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ saved?: string }>
}) {
  const { id } = await params
  const { saved } = await searchParams
  const context = await requireMember()

  const expense = await getExpense(context.organizationId, id)
  if (expense === null) notFound()

  const [receipts, categories, members, partners, approvals] = await Promise.all([
    listReceipts(context.organizationId, id),
    listCategories(context.organizationId),
    listMembers(context.organizationId),
    listPartners(context.organizationId),
    listApprovals(context.organizationId, id),
  ])

  const category = categories.find((item) => item.id === expense.categoryId)
  const payer =
    expense.payerMemberId !== null
      ? members.find((member) => member.id === expense.payerMemberId)
      : undefined
  const partner = partners.find((item) => item.id === expense.partnerId)

  // 署名付き URL は短命。ページを開くたびに発行し直す（要件 10-6）
  const receiptUrls = await Promise.all(
    receipts.map(async (receipt) => ({
      id: receipt.id,
      url: await getViewUrl(context.organizationId, receipt.fileId).catch(() => null),
    })),
  )

  const canSubmit =
    isEditableByPayer(expense.status) && expense.payerMemberId === context.memberId

  const isSelf = expense.payerMemberId === context.memberId

  // 承認できるのは admin 以上、かつ承認待ちのときだけ。
  // 自己承認の可否は最終的に DB 関数が判定するが、画面でも先に伝える。
  const canDecide = can(context.access, 'expense.approve') && expense.status === 'submitted'

  // 承認する人は、承認待ちの経費の勘定科目をここでも直せる（承認待ちの画面と同じ線。2026-12-03）
  const categoryEditable = canChangeCategory({
    canApprove: can(context.access, 'expense.approve'),
    status: expense.status,
    isTransport: expense.isTransport,
    isSelf,
    allowSelfApproval: context.settings.allow_self_approval,
  })

  const payerName =
    payer?.displayName ?? payer?.invitedEmail ?? expense.payerNameOther ?? '不明'

  const memberName = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail]),
  )

  const warnings: string[] = []
  if (expense.taxRateType === 'unknown') warnings.push('税率が「不明」です。')
  if (category?.isUnknown === true) warnings.push('勘定科目が「わからない」です。')
  // 交通費は領収書なしが普通なので警告しない（30,000 円を超える日を除く）
  if (isReceiptMissing(expense)) warnings.push('領収書「なし」で申請されています。')

  return (
    <main>
      <div className="page-head">
        <h1>{expense.description}</h1>
        <span className="badge">{EXPENSE_STATUS_LABELS[expense.status]}</span>
      </div>

      <p>
        {/* 承認する人は承認待ちの一覧から来るので、そこへ戻す */}
        {canDecide ? <Link href="/approvals">← 承認待ちに戻る</Link> : <Link href="/expenses">← 経費一覧に戻る</Link>}
      </p>

      {saved === 'submitted' && (
        <p className="notice success" role="status">直した内容で申請しました。承認をお待ちください。</p>
      )}
      {saved === 'sent' && (
        <p className="notice success" role="status">経費を申請しました。承認をお待ちください。</p>
      )}
      {saved === 'updated' && (
        <p className="notice success" role="status">直した内容を保存しました（まだ申請していません）。</p>
      )}

      {isUnsettled(expense.status, expense.paymentMethod) && (
        <p className="notice">
          この経費は<strong>承認済みですが、まだ返金されていません</strong>。
          管理者が精算処理を行うと「精算済み」になります。
        </p>
      )}

      {warnings.length > 0 && (
        <ul className="notice">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      <section className="panel">
        <h2>内容</h2>
        <dl className="kv">
          <dt>金額（税込）</dt>
          <dd>
            <strong>{YEN.format(expense.amount)} 円</strong>
          </dd>

          <dt>税率</dt>
          <dd>{TAX_RATE_LABELS[expense.taxRateType]}</dd>

          <dt>立替者</dt>
          <dd>
            {payer !== undefined
              ? (payer.displayName ?? payer.invitedEmail)
              : `${expense.payerNameOther ?? '—'}（その他）`}
          </dd>

          <dt>支払方法</dt>
          <dd>
            {PAYMENT_METHOD_LABELS[expense.paymentMethod]}
            {!isSettleable(expense.paymentMethod) && (
              <span className="muted">（記帳のみ・精算対象外）</span>
            )}
          </dd>

          <dt>使用日</dt>
          <dd>{expense.usedOn ?? '—'}</dd>

          <dt>勘定科目</dt>
          <dd>
            {categoryEditable ? (
              <CategoryChangeForm
                expenseId={expense.id}
                currentCategoryId={expense.categoryId}
                currentName={category?.name ?? '—'}
                categories={categories
                  .filter((item) => item.isActive)
                  .map((item) => ({ id: item.id, name: item.name }))}
              />
            ) : (
              (category?.name ?? '—')
            )}
          </dd>

          <dt>取引先・店舗</dt>
          <dd>{partner?.name ?? expense.partnerNameRaw ?? '—'}</dd>

          <dt>領収書</dt>
          <dd>{expense.hasReceipt ? 'あり' : 'なし'}</dd>

          <dt>備考</dt>
          <dd style={{ whiteSpace: 'pre-wrap' }}>{expense.note ?? '—'}</dd>

          <dt>申請日時</dt>
          <dd>{expense.submittedAt === null ? '未申請' : formatJstDateTime(expense.submittedAt)}</dd>
        </dl>
      </section>

      <section className="panel">
        <h2>領収書ファイル（{receipts.length} 件）</h2>

        {receipts.length === 0 ? (
          <p className="muted">添付されていません。</p>
        ) : (
          <ul>
            {receiptUrls.map((receipt, index) =>
              receipt.url === null ? (
                <li key={receipt.id} className="muted">
                  {index + 1} 件目: 閲覧 URL を発行できませんでした
                </li>
              ) : (
                <li key={receipt.id}>
                  <a href={receipt.url} target="_blank" rel="noreferrer">
                    {index + 1} 件目を開く
                  </a>
                </li>
              ),
            )}
          </ul>
        )}

        <p className="muted">
          閲覧 URL は 10 分で失効します。個人情報を含むため、URL を共有しないでください。
        </p>
      </section>

      {approvals.length > 0 && (
        <section className="panel">
          <h2>承認履歴</h2>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>日時</th>
                  <th>操作</th>
                  <th>担当</th>
                  <th>コメント</th>
                </tr>
              </thead>
              <tbody>
                {approvals.map((approval) => (
                  <tr key={approval.id}>
                    <td>{formatJstDateTime(approval.actedAt)}</td>
                    <td>
                      <span className="badge">{APPROVAL_ACTION_LABELS[approval.action]}</span>
                    </td>
                    <td className="person">{memberName.get(approval.approverId) ?? '—'}</td>
                    <td style={{ whiteSpace: 'pre-wrap' }}>{approval.comment ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">承認履歴は追記のみで、後から書き換えられません。</p>
        </section>
      )}

      {canDecide && (
        <section className="panel">
          <h2>承認する</h2>

          {isSelf && !context.settings.allow_self_approval ? (
            <p className="notice">
              自分が立て替えた経費は承認できません。他の管理者に依頼してください。
            </p>
          ) : (
            <>
              <p className="muted">
                領収書と内容を照合してから操作してください。却下した経費は再申請できません。
              </p>
              <DecisionForm
                expenseId={expense.id}
                payerName={payerName}
                amount={expense.amount}
              />
            </>
          )}
        </section>
      )}

      {canSubmit && (
        <section className="panel">
          <h2>{expense.status === 'returned' ? '差戻しへの対応' : '申請'}</h2>
          {!expense.isTransport && (
            <p>
              <Link href={`/expenses/${expense.id}/edit`} className="button">
                内容を直す
              </Link>
            </p>
          )}
          {expense.isTransport && (
            <p className="muted">
              交通費の画面から入れた経費です。金額などを直すときは、経費 →「
              <Link href="/expenses/transport">交通費</Link>」の画面で直してください。
            </p>
          )}
          <p className="muted">内容がこのままでよければ、下のボタンでそのまま申請できます。</p>
          <Form action={submitExistingExpense} submitLabel="このまま申請する">
            <input type="hidden" name="expense_id" value={expense.id} />
          </Form>
        </section>
      )}
    </main>
  )
}
