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
        領収書を先にアップロードしてから、内容を入力します。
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
          .map((category) => ({ value: category.id, label: category.name }))}
        partners={partners.map((partner) => ({ value: partner.id, label: partner.name }))}
        defaultPayerMemberId={context.memberId}
        today={todayInJst()}
      />
    </main>
  )
}
