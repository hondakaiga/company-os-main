import { requireMember } from '@/modules/auth/context'
import { listCategories } from '@/modules/expenses/categories/repository'
import { listMembers } from '@/modules/members/repository'
import { listPartners } from '@/modules/partners/repository'

import { ExpenseForm } from './expense-form'

export const metadata = { title: '経費を申請 | Company OS' }

/** 今日の日付を 'YYYY-MM-DD'（JST）で返す。 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function NewExpensePage() {
  const context = await requireMember()

  const [members, categories, partners] = await Promise.all([
    listMembers(context.organizationId),
    listCategories(context.organizationId),
    listPartners(context.organizationId),
  ])

  return (
    <main>
      <h1>経費を申請</h1>
      <p className="muted">
        領収書を撮って送ると、日付と金額を自動で読み取ります。残りは支払方法と用途を押すだけです。
      </p>

      <ExpenseForm
        members={members
          .filter((member) => member.isActive)
          .map((member) => ({
            value: member.id,
            label: member.displayName ?? member.invitedEmail,
          }))}
        categories={categories
          .filter((category) => category.isActive)
          // 勘定科目として扱わない会社では「わからない」を選択肢に出さない。
          // 任意の項目なので、選ばなければ「わからない」として記録される。
          .filter((category) => context.settings.expense_category_enabled || !category.isUnknown)
          .map((category) => ({ value: category.id, label: category.name }))}
        categoryRequired={context.settings.expense_category_enabled}
        partners={partners.map((partner) => ({ value: partner.id, label: partner.name }))}
        defaultPayerMemberId={context.memberId}
        today={todayInJst()}
      />
    </main>
  )
}
