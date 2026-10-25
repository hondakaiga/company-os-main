import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { canEditPayslip } from '@/modules/payslips/domain/payslip'
import { getPayslip } from '@/modules/payslips/repository'
import { getPayrollProfile } from '@/modules/payroll/repository'

import { PayslipForm } from '../../payslip-form'
import { numberOrDraft } from '@/modules/shared/domain/document-number'

export const metadata = { title: '明細を直す | Company OS' }

export default async function EditPayslipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const loaded = await getPayslip(context.organizationId, id)
  if (loaded === null) notFound()

  const { payslip, items } = loaded

  if (!canEditPayslip(payslip.status)) {
    return (
      <main>
        <h1>明細を直す</h1>
        <p className="notice error">
          この明細はもう直せません。送信済みの明細は破棄して、新しい番号で作り直してください。
        </p>
        <p>
          <Link href={`/payslips/${payslip.id}`}>明細に戻る</Link>
        </p>
      </main>
    )
  }

  const [members, profile] = await Promise.all([
    listMembers(context.organizationId),
    getPayrollProfile(context.organizationId, payslip.memberId),
  ])

  return (
    <main>
      <h1>明細を直す（{numberOrDraft(payslip.slipNumber)}）</h1>
      <p className="muted">保存しただけでは送信されません。</p>

      <PayslipForm
        canChangeMember={false}
        members={members.map((member) => ({
          id: member.id,
          name: member.displayName ?? member.invitedEmail,
          employmentType: member.id === payslip.memberId ? profile.employmentType : null,
          registrationNumber: member.id === payslip.memberId ? profile.registrationNumber : null,
          tradeName: member.id === payslip.memberId ? profile.tradeName : null,
        }))}
        bonusEnabled={context.settings.payroll_bonus_enabled}
        taxRound={context.settings.tax_round}
        values={{
          payslipId: payslip.id,
          memberId: payslip.memberId,
          kind: payslip.kind,
          year: payslip.year,
          month: payslip.month,
          payDate: payslip.payDate,
          note: payslip.note,
          attendance: payslip.attendance,
          consumptionTaxRate: payslip.consumptionTaxRate,
          earnings: items.filter((item) => item.section === 'earning'),
          deductions: items.filter((item) => item.section === 'deduction'),
        }}
      />
    </main>
  )
}
