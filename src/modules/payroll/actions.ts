'use server'

/**
 * 人ごとの給与計算の設定を保存する（管理者）。031・ADR 0018。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, integer, text } from '@/modules/shared/form-data'

import {
  WITHHOLDING_COLUMNS,
  calculatePayroll,
  isStandardMonthly,
  type PayrollProfile,
  type PayrollResult,
  type WithholdingColumn,
} from './domain/calculate'
import { CONTRACT_WITHHOLDINGS, isPrefecture, type ContractWithholding } from './domain/rates'
import { getPayrollProfile, payrollCompanyOf, upsertPayrollProfile } from './repository'

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function updatePayrollProfileAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')

  const memberId = text(formData, 'member_id')
  const members = await listMembers(context.organizationId)
  if (memberId === null || !members.some((member) => member.id === memberId)) {
    return failure('メンバーが見つかりません。')
  }

  const birthDate = text(formData, 'birth_date')
  if (birthDate !== null && (!isDate(birthDate) || birthDate < '1900-01-01')) {
    return failure('生年月日を正しく入れてください。')
  }

  const standardRaw = text(formData, 'standard_monthly')
  const standardMonthly = standardRaw === null ? null : Number(standardRaw)
  if (standardMonthly !== null && !isStandardMonthly(standardMonthly)) {
    return failure('標準報酬月額は一覧から選んでください。')
  }

  const prefectureRaw = text(formData, 'health_prefecture')
  if (prefectureRaw !== null && !isPrefecture(prefectureRaw)) {
    return failure('健康保険の都道府県は一覧から選んでください。')
  }

  const column = text(formData, 'withholding_column') ?? 'kou'
  if (!(WITHHOLDING_COLUMNS as readonly string[]).includes(column)) {
    return failure('所得税の欄（甲欄・乙欄）を選んでください。')
  }

  const contract = text(formData, 'contract_withholding') ?? 'none'
  if (!(CONTRACT_WITHHOLDINGS as readonly string[]).includes(contract)) {
    return failure('業務委託の源泉徴収の区分を選んでください。')
  }

  const dependents = integer(formData, 'dependents') ?? 0
  if (dependents < 0 || dependents > 20) {
    return failure('扶養親族等の数は 0〜20 で入れてください。')
  }

  const june = integer(formData, 'resident_tax_june') ?? 0
  const monthly = integer(formData, 'resident_tax_monthly') ?? 0
  if (june < 0 || monthly < 0 || june > 10_000_000 || monthly > 10_000_000) {
    return failure('住民税の月額を正しく入れてください。')
  }

  const profile: PayrollProfile = {
    birthDate,
    socialInsurance: checkbox(formData, 'social_insurance'),
    healthPrefecture: prefectureRaw,
    employmentInsurance: checkbox(formData, 'employment_insurance'),
    standardMonthly,
    withholdingColumn: column as WithholdingColumn,
    dependents,
    residentTaxJune: june,
    residentTaxMonthly: monthly,
    contractWithholding: contract as ContractWithholding,
  }

  const before = await getPayrollProfile(context.organizationId, memberId)
  await upsertPayrollProfile(context.organizationId, context.userId, memberId, profile)

  // 生年月日と住民税額は個人の情報なので、監査ログには「変えた項目の名前」だけを残す
  const changed = (Object.keys(profile) as Array<keyof PayrollProfile>).filter(
    (key) => before[key] !== profile[key],
  )
  await recordAudit(context, {
    action: 'payroll_profile.updated',
    targetType: 'organization_member',
    targetId: memberId,
    after: { changed },
  })

  revalidatePath(`/payslips/people/${memberId}`)
  revalidatePath('/payslips/people')
  return success('給与の設定を保存しました。')
}

/**
 * 明細の作成画面の「総額から計算」。計算の結果を返すだけで、何も保存しない。
 *
 * 人ごとの設定（生年月日・住民税額など）をブラウザへ送らないため、計算はサーバーで行う。
 */
export async function calculatePayrollAction(input: {
  memberId: string
  kind: 'salary' | 'contract'
  gross: number
  commute: number
  payDate: string | null
  year: number
  month: number
}): Promise<PayrollResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')

  const members = await listMembers(context.organizationId)
  if (!members.some((member) => member.id === input.memberId)) {
    return { ok: false, message: '先に「誰の明細か」を選んでください。' }
  }
  if (input.kind !== 'salary' && input.kind !== 'contract') {
    return { ok: false, message: '支払の種類を選んでください。' }
  }
  if (!Number.isSafeInteger(input.gross) || !Number.isSafeInteger(input.commute)) {
    return { ok: false, message: '金額は整数で入れてください。' }
  }
  if (input.gross > 100_000_000) {
    return { ok: false, message: '総額が大きすぎます。桁を確かめてください。' }
  }
  if (
    !Number.isInteger(input.year) ||
    !Number.isInteger(input.month) ||
    input.month < 1 ||
    input.month > 12
  ) {
    return { ok: false, message: '対象の年と月を正しく入れてください。' }
  }
  if (input.payDate !== null && !isDate(input.payDate)) {
    return { ok: false, message: '支払日を正しく入れてください。' }
  }

  const profile = await getPayrollProfile(context.organizationId, input.memberId)
  return calculatePayroll(input, profile, payrollCompanyOf(context.settings))
}
