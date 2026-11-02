import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { listPayrollProfiles } from '@/modules/payroll/repository'
import { isPayslipKind, kindsFor, memberKindKey as previousKey, type PayslipKind } from '@/modules/payslips/domain/payslip'
import { shiftPayDate } from '@/modules/payslips/domain/bulk'
import { listLatestPayslipsByMember } from '@/modules/payslips/repository'
import { parseYearMonth, previousYearMonth, yearMonthOfDate } from '@/modules/shared/domain/month'

import { PayslipForm, type PayslipMemberOption, type PreviousPayslip } from '../payslip-form'

export const metadata = { title: '明細を作る' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/**
 * 明細を作る。
 *
 * 2 回目からは、人を選ぶと前回の明細の行（支給・控除）が最初から入る（2026-10-25 利用者の指示）。
 * ?member=<メンバー ID> を付けると、その人を選んだ状態・前回の内容を入れた状態で開く（個人の画面から来るとき）。
 * ?kind=bonus を付けると賞与明細書で開く（賞与を使う会社だけ）。
 * ?month=YYYY-MM を付けると、その対象月で開く（月の一覧の「未作成」から来るとき。2026-11-01）。
 * 明細の種類は、個人の給与設定の「雇用か業務委託か」で決まる（036・ADR 0021）。
 */
export default async function NewPayslipPage({
  searchParams,
}: {
  searchParams: Promise<{ member?: string; kind?: string; month?: string }>
}) {
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'payslip.manage')) redirect('/settings/no-permission')

  const { member, kind: kindParam, month } = await searchParams
  const [members, latest, profiles] = await Promise.all([
    listMembers(context.organizationId),
    listLatestPayslipsByMember(context.organizationId),
    listPayrollProfiles(context.organizationId),
  ])
  const active = members.filter((item) => item.isActive)
  const bonusEnabled = context.settings.payroll_bonus_enabled
  const options: PayslipMemberOption[] = active.map((item) => {
    const profile = profiles.get(item.id)
    return {
      id: item.id,
      name: item.displayName ?? item.invitedEmail,
      employmentType: profile?.employmentType ?? null,
      registrationNumber: profile?.registrationNumber ?? null,
      tradeName: profile?.tradeName ?? null,
    }
  })

  // 明細を作るのは締めたあと。既定は先月にしておく（月の一覧から来たときは、その月）
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const target = parseYearMonth(month) ?? previousYearMonth(thisMonth)

  const previousByMember: Record<string, PreviousPayslip> = {}
  for (const { payslip, items } of latest.values()) {
    if (!active.some((item) => item.id === payslip.memberId)) continue
    previousByMember[previousKey(payslip.memberId, payslip.kind)] = {
      label: `${payslip.year}年${payslip.month}月分`,
      kind: payslip.kind,
      attendance: payslip.attendance,
      consumptionTaxRate: payslip.consumptionTaxRate,
      earnings: items
        .filter((item) => item.section === 'earning')
        .map(({ name, amount, taxable, category }) => ({ name, amount, taxable, category })),
      deductions: items
        .filter((item) => item.section === 'deduction')
        .map(({ name, amount, category }) => ({ name, amount, category })),
      nextPayDate: shiftPayDate(payslip.payDate, { year: payslip.year, month: payslip.month }, target),
    }
  }

  const chosen = member !== undefined && active.some((item) => item.id === member) ? member : ''
  const chosenOption = options.find((item) => item.id === chosen)
  const allowed = kindsFor(chosenOption?.employmentType ?? null, bonusEnabled)
  const requested: PayslipKind | null = isPayslipKind(kindParam) ? kindParam : null
  const kind: PayslipKind = requested !== null && allowed.includes(requested) ? requested : allowed[0]!
  const initial = chosen === '' ? undefined : previousByMember[previousKey(chosen, kind)]

  return (
    <main>
      <h1>明細を作る</h1>
      <p className="muted">
        保存しただけでは送信されません。保存すると内容を確かめる画面に進み、そこから本人に送ります。
        2 回目からは、人を選ぶと前回の明細の内容が入ります。
      </p>

      <PayslipForm
        canChangeMember
        members={options}
        previousByMember={previousByMember}
        appliedLabel={initial?.label ?? null}
        bonusEnabled={bonusEnabled}
        taxRound={context.settings.tax_round}
        values={{
          payslipId: null,
          memberId: chosen,
          kind,
          year: target.year,
          month: target.month,
          payDate: initial?.nextPayDate ?? null,
          note: null,
          attendance: initial?.attendance ?? {},
          consumptionTaxRate: initial?.consumptionTaxRate ?? (kind === 'contract' ? 10 : null),
          earnings: initial?.earnings ?? [],
          deductions: initial?.deductions ?? [],
        }}
      />
    </main>
  )
}
