import Link from 'next/link'
import { notFound } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { listCategories } from '@/modules/expenses/categories/repository'
import { getExpense, listReceipts } from '@/modules/expenses/repository'
import { listMembers } from '@/modules/members/repository'
import { listPartners } from '@/modules/partners/repository'

import { ExpenseForm } from '../../new/expense-form'

export const metadata = { title: '経費を直す | Company OS' }

/** 今日の日付を 'YYYY-MM-DD'（JST）で返す。 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/**
 * 下書き・差戻しの経費を直す画面。
 *
 * 【誰が直せるか】
 *   立て替えた本人だけ。状態が「下書き」か「差戻し」のときだけ。
 *   DB の RLS（expenses_update）と同じ線で、ここでは分かる文言を出すために先に確かめる。
 *   承認済み・精算済みは直せない（承認した内容が後から変わると、承認の意味がなくなるため）。
 *
 * 【新規と同じフォームを使う】
 *   入力欄が 2 系統あると、片方だけ直し忘れる。初期値を渡して同じフォームで直す。
 */
export default async function EditExpensePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const context = await requireMember()

  const expense = await getExpense(context.organizationId, id)
  if (expense === null) notFound()

  const back = (
    <p>
      <Link href={`/expenses/${expense.id}`}>← 経費の詳細に戻る</Link>
    </p>
  )

  const editable = expense.status === 'draft' || expense.status === 'returned'
  const isOwn = expense.payerMemberId === context.memberId

  if (!editable || !isOwn || expense.isTransport) {
    return (
      <main>
        <h1>経費を直す</h1>
        <p className="notice error" role="alert">
          {!isOwn
            ? '自分が立て替えた経費だけ直せます。'
            : expense.isTransport
              ? '交通費の画面から入れた経費は、経費 →「交通費」の画面で直してください。'
              : 'この経費はもう直せません。直せるのは「下書き」と「差戻し」の経費だけです。'}
        </p>
        {back}
      </main>
    )
  }

  const [members, categories, partners, receipts] = await Promise.all([
    listMembers(context.organizationId),
    listCategories(context.organizationId),
    listPartners(context.organizationId),
    listReceipts(context.organizationId, expense.id),
  ])

  return (
    <main>
      <h1>経費を直す</h1>
      {back}
      <p className="muted">
        直したら「直して申請する」を押してください。「保存だけする」を押すと、申請せずに今の状態
        （{expense.status === 'returned' ? '差戻し' : '下書き'}）のまま保存します。
      </p>

      <ExpenseForm
        members={members
          .filter((member) => member.isActive)
          .map((member) => ({ value: member.id, label: member.displayName ?? member.invitedEmail }))}
        categories={categories
          .filter((category) => category.isActive)
          .filter((category) => context.settings.expense_category_enabled || !category.isUnknown)
          .map((category) => ({ value: category.id, label: category.name }))}
        categoryRequired={context.settings.expense_category_enabled}
        partners={partners.map((partner) => ({ value: partner.id, label: partner.name }))}
        defaultPayerMemberId={context.memberId}
        today={todayInJst()}
        initial={{
          expenseId: expense.id,
          payerMemberId: expense.payerMemberId,
          payerNameOther: expense.payerNameOther,
          usedOn: expense.usedOn,
          amount: expense.amount,
          paymentMethod: expense.paymentMethod,
          categoryId: expense.categoryId,
          taxRateType: expense.taxRateType,
          description: expense.description,
          partnerId: expense.partnerId,
          partnerNameRaw: expense.partnerNameRaw,
          hasReceipt: expense.hasReceipt,
          note: expense.note,
          receiptCount: receipts.length,
        }}
      />
    </main>
  )
}
