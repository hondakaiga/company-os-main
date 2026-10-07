import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { previousYearMonth, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipForm } from '../payslip-form'

export const metadata = { title: '明細を作る | Company OS' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function NewPayslipPage() {
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const members = await listMembers(context.organizationId)
  const active = members.filter((member) => member.isActive)

  // 明細を作るのは締めたあと。既定は先月にしておく
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const target = previousYearMonth(thisMonth)

  return (
    <main>
      <h1>明細を作る</h1>
      <p className="muted">
        保存しただけでは送信されません。保存すると内容を確かめる画面に進み、そこから本人に送ります。
      </p>

      <PayslipForm
        canChangeMember
        members={active.map((member) => ({
          id: member.id,
          name: member.displayName ?? member.invitedEmail,
        }))}
        values={{
          payslipId: null,
          memberId: '',
          kind: 'contract',
          year: target.year,
          month: target.month,
          payDate: null,
          note: null,
          earnings: [],
          deductions: [],
        }}
      />
    </main>
  )
}
