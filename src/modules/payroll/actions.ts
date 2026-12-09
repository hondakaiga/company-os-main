'use server'

/**
 * 個人の給与計算の設定を保存する（管理者）。031・ADR 0018。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import {
  EMPLOYMENT_TYPES,
  isPayslipKind,
  kindsFor,
  parseRegistrationNumber,
  type EmploymentType,
  type PayslipKind,
} from '@/modules/payslips/domain/payslip'
import { findPreviousSalary, listBonusesForMember } from '@/modules/payslips/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, integer, text } from '@/modules/shared/form-data'

import {
  GENDERS,
  WITHHOLDING_COLUMNS,
  calculatePayroll,
  type Gender,
  autoDeductionNames,
  isStandardMonthly,
  type PayrollProfile,
  type PayrollResult,
  type WithholdingColumn,
} from './domain/calculate'
import {
  CONTRACT_WITHHOLDINGS,
  RULES_REVIEW_BY,
  formatPlainDate,
  isPrefecture,
  rulesReviewState,
  type ContractWithholding,
} from './domain/rates'
import { calculateBonus } from './domain/bonus'
import { COMMUTE_METHODS, type CommuteMethod } from './domain/commute'
import { parseLeavesInput, parseResidentTaxInput, parseStandardHistoryInput } from './domain/profile-json'
import { normalizePayee, type PayeeAccount } from './domain/zengin'
import { getPayrollProfile, payrollCompanyOf, savePayeeAccount, upsertPayrollProfile } from './repository'
import { loadStandardReview } from './standard-review'
import type { StandardHistoryEntry } from './domain/eligibility'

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
  requireCapability(context, 'payroll.profile')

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
    return failure('所得税の欄（甲欄・乙欄・丙欄）を選んでください。')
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

  // 035: 役員・非居住者・通勤・資格の取得と喪失・標準報酬月額の履歴・休業・住民税の表
  const commuteMethod = text(formData, 'commute_method') ?? 'unset'
  if (!(COMMUTE_METHODS as readonly string[]).includes(commuteMethod)) {
    return failure('通勤の方法を選んでください。')
  }
  const distanceRaw = text(formData, 'commute_distance_km')
  const distance = distanceRaw === null ? null : Number(distanceRaw.replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)))
  if (distance !== null && (!Number.isFinite(distance) || distance < 0 || distance > 999)) {
    return failure('片道の距離は km で、0〜999 の数を入れてください（例: 12.5）。')
  }
  if ((commuteMethod === 'vehicle' || commuteMethod === 'both') && distance === null) {
    return failure('車などで通勤する方は、片道の距離を入れてください。')
  }
  const transit = integer(formData, 'commute_transit_monthly') ?? 0
  const parking = integer(formData, 'commute_parking_monthly') ?? 0
  if (transit < 0 || parking < 0 || transit > 10_000_000 || parking > 10_000_000) {
    return failure('通勤の運賃・駐車場の料金を正しく入れてください。')
  }

  const acquiredOn = text(formData, 'social_acquired_on')
  const lostOn = text(formData, 'social_lost_on')
  if ((acquiredOn !== null && !isDate(acquiredOn)) || (lostOn !== null && !isDate(lostOn))) {
    return failure('資格取得日・資格喪失日を正しく入れてください。')
  }
  if (acquiredOn !== null && lostOn !== null && lostOn < acquiredOn) {
    return failure('資格喪失日は、資格取得日より後の日にしてください。')
  }

  const history = parseStandardHistoryInput(text(formData, 'standard_history'))
  if (!history.ok) return failure(history.message)
  const leaves = parseLeavesInput(text(formData, 'leaves'))
  if (!leaves.ok) return failure(leaves.message)
  const residentTable = parseResidentTaxInput(text(formData, 'resident_tax_table'))
  if (!residentTable.ok) return failure(residentTable.message)

  // 036: 雇用形態と、業務委託の方の登録番号・屋号
  const employmentRaw = text(formData, 'employment_type')
  if (employmentRaw !== null && !(EMPLOYMENT_TYPES as readonly string[]).includes(employmentRaw)) {
    return failure('雇用か業務委託かを選んでください。')
  }
  const registration = parseRegistrationNumber(text(formData, 'registration_number') ?? '')
  if (!registration.ok) {
    return failure('登録番号は「T」と 13 桁の数字で入れてください（例: T1234567890123）。登録していない方は空のままにします。')
  }
  const tradeName = text(formData, 'trade_name')
  if (tradeName !== null && tradeName.length > 100) return failure('屋号は 100 文字までです。')
  const employmentType = employmentRaw as EmploymentType | null

  // 040: 源泉徴収票・賃金台帳・納付一覧に載せる欄
  const nameKana = text(formData, 'name_kana')
  if (nameKana !== null && nameKana.length > 100) return failure('フリガナは 100 文字までです。')
  const genderRaw = text(formData, 'gender')
  if (genderRaw !== null && !(GENDERS as readonly string[]).includes(genderRaw)) return failure('性別を選んでください。')
  const address = text(formData, 'address')
  if (address !== null && address.length > 200) return failure('住所は 200 文字までです。')
  const hiredOn = text(formData, 'hired_on')
  const retiredOn = text(formData, 'retired_on')
  if ((hiredOn !== null && !isDate(hiredOn)) || (retiredOn !== null && !isDate(retiredOn))) {
    return failure('入社日・退職日を正しく入れてください。')
  }
  if (hiredOn !== null && retiredOn !== null && retiredOn < hiredOn) {
    return failure('退職日は、入社日より後の日にしてください。')
  }
  const residentCity = text(formData, 'resident_city')
  if (residentCity !== null && residentCity.length > 50) return failure('住民税の納付先は 50 文字までです。')

  const profile: PayrollProfile = {
    employmentType,
    registrationNumber: employmentType === 'contractor' ? registration.value : null,
    tradeName: employmentType === 'contractor' ? tradeName : null,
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
    isOfficer: checkbox(formData, 'is_officer'),
    nonResident: checkbox(formData, 'non_resident'),
    commute: {
      method: commuteMethod as CommuteMethod,
      distanceKm: distance === null ? null : Math.round(distance * 10) / 10,
      transitMonthly: transit,
      parkingMonthly: parking,
    },
    socialAcquiredOn: acquiredOn,
    socialLostOn: lostOn,
    standardHistory: history.value,
    leaves: leaves.value,
    residentTaxTable: residentTable.value,
    nameKana,
    gender: genderRaw as Gender | null,
    address,
    hiredOn,
    retiredOn,
    residentCity,
  }

  const before = await getPayrollProfile(context.organizationId, memberId)
  await upsertPayrollProfile(context.organizationId, context.userId, memberId, profile)

  // 生年月日と住民税額は個人の情報なので、監査ログには「変えた項目の名前」だけを残す
  const changed = (Object.keys(profile) as Array<keyof PayrollProfile>).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(profile[key]),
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
 * 個人の設定（生年月日・住民税額など）をブラウザへ送らないため、計算はサーバーで行う。
 */
export async function calculatePayrollAction(input: {
  memberId: string
  kind: PayslipKind
  /** 給与・賞与: 支給の総額。業務委託: 源泉徴収の対象（税抜の報酬。立替経費を除く） */
  gross: number
  /** うち非課税の通勤手当など（給与だけ） */
  commute: number
  payDate: string | null
  year: number
  month: number
  /** 賞与: 前月の社会保険料等控除後の給与。undefined なら前月の給与明細から探す */
  previousSalary?: number | null
  /** 賞与: 計算の対象の期間が 6 か月を超える */
  longPeriod?: boolean
  /** 直している明細（賞与の累計から除く） */
  payslipId?: string | null
  /** 給与: 勤怠の出勤日数（丙欄に使う） */
  workDays?: number | null
}): Promise<PayrollResult> {
  const context = await requireMember()
  // 明細の計算（作る・直すときに使う）。給与明細を作る人だけ（047）
  requireCapability(context, 'payslip.manage')

  const members = await listMembers(context.organizationId)
  if (!members.some((member) => member.id === input.memberId)) {
    return { ok: false, message: '先に「誰の明細か」を選んでください。' }
  }
  if (!isPayslipKind(input.kind)) {
    return { ok: false, message: '支払の種類を選んでください。' }
  }
  if (input.kind === 'bonus' && !context.settings.payroll_bonus_enabled) {
    return { ok: false, message: '賞与の明細は、会社設定 →「給与」のタブでオンにすると使えます。' }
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
  if (
    input.workDays !== undefined &&
    input.workDays !== null &&
    (!Number.isFinite(input.workDays) || input.workDays < 0 || input.workDays > 31)
  ) {
    return { ok: false, message: '勤怠の出勤日数は 0〜31 で入れてください。' }
  }
  if (
    input.previousSalary !== undefined &&
    input.previousSalary !== null &&
    (!Number.isSafeInteger(input.previousSalary) || input.previousSalary < 0 || input.previousSalary > 100_000_000)
  ) {
    return { ok: false, message: '前月の給与は 0 以上の整数で入れてください。' }
  }

  const profile = await getPayrollProfile(context.organizationId, input.memberId)
  const company = payrollCompanyOf(context.settings)

  let result: PayrollResult
  if (input.kind === 'bonus') {
    if (input.payDate === null) {
      return { ok: false, message: '支払日を入れてください（賞与は、払った月の料率・上限・税額表で計算します）。' }
    }
    let previousSalary: number | null
    let previousNote: string | null = null
    if (input.previousSalary === undefined) {
      const found = await findPreviousSalary(context.organizationId, input.memberId, input.payDate)
      previousSalary = found?.amount ?? null
      if (found !== null) previousNote = `前月の給与 ${found.amount.toLocaleString('ja-JP')} 円は ${found.label} から出しました（違うときは欄に入れて計算し直してください）`
    } else {
      previousSalary = input.previousSalary
    }
    const priorBonuses = await listBonusesForMember(context.organizationId, input.memberId, input.payslipId ?? null)
    result = calculateBonus(
      { gross: input.gross, payDate: input.payDate, previousSalary, longPeriod: input.longPeriod === true, priorBonuses },
      profile,
      company,
    )
    if (result.ok && previousNote !== null) result.basis.push(previousNote)
  } else {
    result = calculatePayroll({ ...input, kind: input.kind }, profile, company)
  }

  // 雇用形態と明細の種類が合っていなければ知らせる
  if (result.ok && profile.employmentType !== null && !kindsFor(profile.employmentType, true).includes(input.kind)) {
    result.warnings.unshift(
      `この方は個人の給与設定で「${profile.employmentType === 'contractor' ? '業務委託' : '雇用'}」になっています。明細の種類を確かめてください。`,
    )
  }
  // 法令の値の確認期限が切れていたら、結果に必ず書き添える（改正が反映されていないかもしれない）
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
  if (result.ok && rulesReviewState(today) === 'overdue') {
    result.warnings.unshift(
      `料率・税額表の確認期限（${formatPlainDate(RULES_REVIEW_BY)}）を過ぎています。法改正が反映されていないおそれがあります。新しい値は公開され次第、自動で取り込まれます。それまでは公表されている料率と照らし合わせてください。`,
    )
  }
  // 画面がもう一度計算するとき、置き換える行の名前（追加の法定控除の名前を含む。ADR 0043）
  return result.ok ? { ...result, autoNames: autoDeductionNames() } : result
}

/**
 * 標準報酬月額の見直し（定時決定・随時改定）の候補を、履歴に入れる（2026-10-26）。
 *
 * 画面から送られた額は使わず、サーバーでもう一度判定して、同じ月から始まる候補の額を入れる
 * （画面を開いたあとに明細が直されていても、いまの明細で決まる額になる）。
 * 同じ月から始まる履歴が既にあれば、置き換える。
 */
export async function addStandardHistoryAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payroll.profile')

  const memberId = text(formData, 'member_id')
  const members = await listMembers(context.organizationId)
  if (memberId === null || !members.some((member) => member.id === memberId)) {
    return failure('対象の人が見つかりません。画面を開き直してください。')
  }
  const reason = text(formData, 'reason')
  const fromMatch = /^(\d{4})-(\d{2})$/.exec(text(formData, 'from') ?? '')
  if ((reason !== 'regular' && reason !== 'change') || fromMatch === null) {
    return failure('登録する内容が読み取れません。画面を開き直してください。')
  }
  const from = { year: Number(fromMatch[1]), month: Number(fromMatch[2]) }

  const profile = await getPayrollProfile(context.organizationId, memberId)
  const review = await loadStandardReview(context.organizationId, memberId, profile)
  const amount =
    reason === 'regular'
      ? review.regular.kind === 'decided' && review.regular.from.year === from.year && review.regular.from.month === from.month
        ? review.regular.next
        : null
      : (review.changes.find((item) => item.from.year === from.year && item.from.month === from.month)?.next ?? null)
  if (amount === null) {
    return failure('いまの明細では、この見直しの候補が出なくなりました。画面を開き直して確かめてください。')
  }

  const history: StandardHistoryEntry[] = [
    ...profile.standardHistory.filter((entry) => !(entry.from.year === from.year && entry.from.month === from.month)),
    { from, amount, reason },
  ]
  await upsertPayrollProfile(context.organizationId, context.userId, memberId, { ...profile, standardHistory: history })
  await recordAudit(context, {
    action: 'payroll_profile.updated',
    targetType: 'organization_member',
    targetId: memberId,
    after: { changed: ['standardHistory'], reason, from: `${from.year}-${String(from.month).padStart(2, '0')}` },
  })

  revalidatePath(`/payslips/people/${memberId}`)
  return success(
    `${from.year}年${from.month}月分の保険料から、標準報酬月額 ${new Intl.NumberFormat('ja-JP').format(amount)} 円を使うように登録しました。`,
  )
}

/**
 * 給与の振込先（041）。全銀形式の振込データに使う。すべて空にすると消す。
 * 口座は個人の情報なので、監査ログには変えたことだけを残す（番号は残さない）。
 */
export async function updatePayeeAccountAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payroll.profile')
  const memberId = text(formData, 'member_id')
  const members = await listMembers(context.organizationId)
  if (memberId === null || !members.some((member) => member.id === memberId)) return failure('メンバーが見つかりません。')

  const fields = ['bankCode', 'bankName', 'branchCode', 'branchName', 'accountType', 'accountNumber', 'holderKana'] as const
  const raw = Object.fromEntries(fields.map((field) => [field, text(formData, `payee_${field}`) ?? ''])) as Record<
    (typeof fields)[number],
    string
  >
  const filled = fields.some((field) => field !== 'accountType' && raw[field] !== '')
  let payee: PayeeAccount | null = null
  if (filled) {
    const normalized = normalizePayee({ ...raw, accountType: raw.accountType as PayeeAccount['accountType'] })
    if (!normalized.ok) {
      return failure(
        '振込先の入力を確かめてください。',
        Object.fromEntries(normalized.issues.map((issue) => [`payee_${issue.field}`, issue.message])),
      )
    }
    payee = normalized.value
  }
  await savePayeeAccount(context.organizationId, context.userId, memberId, payee)
  await recordAudit(context, {
    action: 'payroll_profile.updated',
    targetType: 'organization_member',
    targetId: memberId,
    after: { changed: ['payeeAccount'] },
  })
  revalidatePath(`/payslips/people/${memberId}`)
  revalidatePath('/payslips')
  return success(payee === null ? '振込先を消しました。' : '振込先を保存しました。')
}
