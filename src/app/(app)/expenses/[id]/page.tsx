import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Form } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { submitExistingExpense } from '@/modules/expenses/actions'
import { listCategories } from '@/modules/expenses/categories/repository'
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
import { listMembers } from '@/modules/members/repository'
import { listPartners } from '@/modules/partners/repository'

export const metadata = { title: '経費の詳細 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

export default async function ExpenseDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const context = await requireMember()

  const expense = await getExpense(context.organizationId, id)
  if (expense === null) notFound()

  const [receipts, categories, members, partners] = await Promise.all([
    listReceipts(context.organizationId, id),
    listCategories(context.organizationId),
    listMembers(context.organizationId),
    listPartners(context.organizationId),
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

  const warnings: string[] = []
  if (expense.taxRateType === 'unknown') warnings.push('税率が「不明」です。')
  if (category?.isUnknown === true) warnings.push('勘定科目が「わからない」です。')
  if (!expense.hasReceipt) warnings.push('領収書「なし」で申請されています。')

  return (
    <main>
      <div className="page-head">
        <h1>{expense.description}</h1>
        <span className="badge">{EXPENSE_STATUS_LABELS[expense.status]}</span>
      </div>

      <p>
        <Link href="/expenses">← 経費一覧に戻る</Link>
      </p>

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
          <dd>{category?.name ?? '—'}</dd>

          <dt>取引先・店舗</dt>
          <dd>{partner?.name ?? expense.partnerNameRaw ?? '—'}</dd>

          <dt>領収書</dt>
          <dd>{expense.hasReceipt ? 'あり' : 'なし'}</dd>

          <dt>備考</dt>
          <dd style={{ whiteSpace: 'pre-wrap' }}>{expense.note ?? '—'}</dd>

          <dt>申請日時</dt>
          <dd>{expense.submittedAt ?? '未申請'}</dd>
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

      {canSubmit && (
        <section className="panel">
          <h2>{expense.status === 'returned' ? '差戻しへの対応' : '申請'}</h2>
          <Form action={submitExistingExpense} submitLabel="申請する">
            <input type="hidden" name="expense_id" value={expense.id} />
          </Form>
        </section>
      )}
    </main>
  )
}
