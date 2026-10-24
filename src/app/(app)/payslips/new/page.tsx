import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { listLatestPayslipsByMember } from '@/modules/payslips/repository'
import { previousYearMonth, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipForm, type PreviousPayslip } from '../payslip-form'

export const metadata = { title: '明細を作る | Company OS' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/**
 * 明細を作る。
 *
 * 2 回目からは、人を選ぶと前回の明細の行（支給・控除）が最初から入る（2026-10-25 利用者の指示）。
 * ?member=<メンバー ID> を付けると、その人を選んだ状態・前回の内容を入れた状態で開く（人ごとの画面から来るとき）。
 */
export default async function NewPayslipPage({
  searchParams,
}: {
  searchParams: Promise<{ member?: string }>
}) {
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const { member } = await searchParams
  const [members, latest] = await Promise.all([
    listMembers(context.organizationId),
    listLatestPayslipsByMember(context.organizationId),
  ])
  const active = members.filter((item) => item.isActive)

  // 明細を作るのは締めたあと。既定は先月にしておく
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const target = previousYearMonth(thisMonth)

  const previousByMember: Record<string, PreviousPayslip> = {}
  for (const [memberId, { payslip, items }] of latest) {
    if (!active.some((item) => item.id === memberId)) continue
    previousByMember[memberId] = {
      label: `${payslip.year}年${payslip.month}月分`,
      kind: payslip.kind,
      earnings: items.filter((item) => item.section === 'earning').map(({ name, amount }) => ({ name, amount })),
      deductions: items.filter((item) => item.section === 'deduction').map(({ name, amount }) => ({ name, amount })),
    }
  }

  const chosen = member !== undefined && active.some((item) => item.id === member) ? member : ''
  const initial = chosen === '' ? undefined : previousByMember[chosen]

  return (
    <main>
      <h1>明細を作る</h1>
      <p className="muted">
        保存しただけでは送信されません。保存すると内容を確かめる画面に進み、そこから本人に送ります。
        2 回目からは、人を選ぶと前回の明細の内容が入ります。
      </p>

      <PayslipForm
        canChangeMember
        members={active.map((item) => ({
          id: item.id,
          name: item.displayName ?? item.invitedEmail,
        }))}
        previousByMember={previousByMember}
        appliedLabel={initial?.label ?? null}
        values={{
          payslipId: null,
          memberId: chosen,
          kind: initial?.kind ?? 'contract',
          year: target.year,
          month: target.month,
          payDate: null,
          note: null,
          earnings: initial?.earnings ?? [],
          deductions: initial?.deductions ?? [],
        }}
      />
    </main>
  )
}
