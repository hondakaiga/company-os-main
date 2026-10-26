import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { canCorrectPayslip, canEditPayslip, formatSentDate, payslipLabel } from '@/modules/payslips/domain/payslip'
import { getPayslip } from '@/modules/payslips/repository'
import { getPayrollProfile } from '@/modules/payroll/repository'

import { PayslipForm } from '../../payslip-form'

export const metadata = { title: '明細を直す' }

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
          {canCorrectPayslip(payslip)
            ? '送信済みの明細はそのままでは直せません。明細の画面の「直して送り直す」から訂正版を作って直してください。'
            : payslip.supersededBy !== null
              ? 'この明細には訂正版があります。訂正版の方を直してください。'
              : 'この明細はもう直せません。送信済みの支払明細書は破棄して、作り直してください。'}
        </p>
        <p>
          <Link href={`/payslips/${payslip.id}`}>明細に戻る</Link>
        </p>
      </main>
    )
  }

  const [members, profile, original] = await Promise.all([
    listMembers(context.organizationId),
    getPayrollProfile(context.organizationId, payslip.memberId),
    payslip.correctsPayslipId === null
      ? Promise.resolve(null)
      : getPayslip(context.organizationId, payslip.correctsPayslipId),
  ])
  const isCorrection = payslip.correctsPayslipId !== null
  const originalSentAt = original?.payslip.sentAt ?? null

  return (
    <main>
      <h1>
        {isCorrection ? '訂正版を直す' : '明細を直す'}（
        {payslipLabel({ kind: payslip.kind, year: payslip.year, month: payslip.month })}）
      </h1>
      {isCorrection ? (
        <p className="notice" role="note">
          {originalSentAt !== null ? `${formatSentDate(originalSentAt)} に送った` : '先に送った'}
          明細の内容を写してあります。誤りのある所を直して保存し、明細の画面で「訂正版を本人に送る」を押してください。
          送るまでは、本人には元の明細が見えたままです。訂正をやめるときは、明細の画面で訂正版を削除します。
        </p>
      ) : (
        <p className="muted">保存しただけでは送信されません。</p>
      )}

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
        autoCalcEnabled={context.settings.payroll_auto_calc_enabled}
        lockTarget={isCorrection}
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
