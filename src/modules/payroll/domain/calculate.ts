/**
 * 総額から控除を計算する（純粋関数）。ADR 0018。
 *
 * 【計算の結果は「下書きの行」】
 *   ここで出した金額は明細の入力欄に入るだけで、管理者が見て直してから保存する。
 *   保存される合計は従来どおり DB（app.save_payslip）が行から計算する。
 *   個人の事情（月の途中の入社・退職、随時改定、賞与、端数の特約など）は
 *   ここでは扱えないため、必ず人の目を通す形にする。
 *
 * 【雇用（給与明細）】
 *   1. 社会保険料 … 標準報酬月額 × 料率 ÷ 2（本人負担）。
 *      健康保険 → ＋子ども・子育て支援金 → ＋介護保険 の順に「合算した率」で計算し、
 *      端数処理した合計から前の項目を引いて各項目の額にする（合計が料率の合算と一致する）。
 *      端数は 50 銭以下切り捨て・50 銭超切り上げ（給与から控除する場合の原則）。
 *   2. 雇用保険料 … 賃金の総額（通勤手当を含む）× 労働者負担率。端数は同じ。
 *   3. 所得税 … 月額表の甲欄を「電子計算機等を使用して計算する方法」（財務省告示）で。
 *      月額表と数十円ずれることがあるが、告示に基づく正式な計算方法である。
 *      丙欄（日雇い・2 か月以内の短期の雇用）は日額表の丙欄を、出勤日数で 1 日あたりにして引く（040）。
 *   4. 住民税 … 市区町村の通知の月額（6 月分と 7 月〜翌 5 月分）をそのまま。
 *
 * 【業務委託（支払明細書）】
 *   源泉徴収の区分（報酬・料金／外交員報酬／しない）に従って計算する。
 */

import { inferDeductionCategory, type DeductionCategory } from '@/modules/payslips/domain/item-category'
import {
  CHILD_SUPPORT_RATES,
  CHILD_SUPPORT_START,
  EXTRA_DEDUCTION_RULES,
  EMPLOYMENT_RATES,
  FEE_HIGH_RATE,
  FEE_RATE,
  FEE_THRESHOLD,
  HEALTH_GRADES,
  HEI_DAILY_TABLES,
  KYOKAI_CARE_RATES,
  KYOKAI_HEALTH_RATES,
  OTSU_SIMPLE_LIMIT,
  OTSU_SIMPLE_RATE,
  PENSION_RATE,
  PENSION_STANDARD_MAX,
  PENSION_STANDARD_MIN,
  PREFECTURE_LABELS,
  SALESPERSON_DEDUCTION,
  STANDARD_MONTHLY_VALUES,
  WITHHOLDING_TABLES,
  monthIndex,
  NON_RESIDENT_RATE,
  type ContractWithholding,
  type EmploymentBusiness,
  type Prefecture,
} from './rates'
import { extraDeductionsFor } from './extra-deductions'
import type { EmploymentType } from '@/modules/payslips/domain/payslip'

import { commuteLimit, EMPTY_COMMUTE, type CommuteSetting } from './commute'
import {
  leaveExemption,
  LEAVE_KIND_LABELS,
  residentTaxSlot,
  socialMembership,
  standardFor,
  STANDARD_REASON_LABELS,
  type LeavePeriod,
  type ResidentTaxTable,
  type StandardHistoryEntry,
} from './eligibility'

export const RATE_UNIT = 100000
const YEN = new Intl.NumberFormat('ja-JP')

// ---------------------------------------------------------------------------
// 入力
// ---------------------------------------------------------------------------

/** 会社の設定（organization_settings の payroll_*） */
export interface PayrollCompany {
  /** 協会けんぽの支部。健康保険組合なら null にして料率を入れる */
  prefecture: Prefecture | null
  /** 健康保険組合の健康保険料率（全額・%）。入っていれば協会けんぽより優先 */
  healthRatePercent: number | null
  /** 健康保険組合の介護保険料率（全額・%） */
  careRatePercent: number | null
  employmentBusiness: EmploymentBusiness
  /** 社会保険料を引く月。翌月徴収なら「支払月の前月分」を引く */
  collection: 'next_month' | 'same_month'
}

export const WITHHOLDING_COLUMNS = ['kou', 'otsu', 'hei'] as const
export type WithholdingColumn = (typeof WITHHOLDING_COLUMNS)[number]

export const WITHHOLDING_COLUMN_LABELS: Record<WithholdingColumn, string> = {
  kou: '甲欄（扶養控除等申告書を出している）',
  otsu: '乙欄（出していない・2 か所目の勤務先）',
  hei: '丙欄（日雇い・2 か月以内の短期の雇用）',
}

export const GENDERS = ['male', 'female'] as const
export type Gender = (typeof GENDERS)[number]
export const GENDER_LABELS: Record<Gender, string> = { male: '男', female: '女' }

/** 個人の給与の設定（member_payroll_profiles） */
export interface PayrollProfile {
  /** 雇用か業務委託か（036）。明細の種類を決める。未設定は null */
  employmentType: EmploymentType | null
  /** 業務委託の方の登録番号（T＋13 桁）と屋号（036） */
  registrationNumber: string | null
  tradeName: string | null
  /** 'YYYY-MM-DD'。介護保険（40〜64 歳）・厚生年金（70 歳まで）・健康保険（75 歳まで）の判定に使う */
  birthDate: string | null
  /** 社会保険（健康保険・厚生年金）に入っている */
  socialInsurance: boolean
  /**
   * 協会けんぽの都道府県（この人が加入している事業所の所在地。033）。null なら会社の設定と同じ。
   * 料率は住所ではなく、加入している事業所（適用事業所）の都道府県で決まる。
   * 支店などが別の都道府県で適用事業所になっていて、そこで加入している人だけ変える。
   */
  healthPrefecture: Prefecture | null
  /** 雇用保険に入っている */
  employmentInsurance: boolean
  /** 登録した標準報酬月額（健康保険の等級の額）。null ならその月の総額から仮に決める */
  standardMonthly: number | null
  withholdingColumn: WithholdingColumn
  /** 源泉徴収税額表の「扶養親族等の数」 */
  dependents: number
  /** 住民税（特別徴収）の 6 月分 */
  residentTaxJune: number
  /** 住民税（特別徴収）の 7 月〜翌 5 月分 */
  residentTaxMonthly: number
  /** 業務委託の源泉徴収の区分 */
  contractWithholding: ContractWithholding
  /** 役員（雇用保険はかからない。035） */
  isOfficer: boolean
  /** 非居住者（所得税は 20.42%。035） */
  nonResident: boolean
  /** 通勤の方法（非課税限度額を出す。035） */
  commute: CommuteSetting
  /** 社会保険の資格取得日・資格喪失日（退職日の翌日）。035 */
  socialAcquiredOn: string | null
  socialLostOn: string | null
  /** 標準報酬月額の履歴（035）。無ければ standardMonthly を使う */
  standardHistory: readonly StandardHistoryEntry[]
  /** 産前産後休業・育児休業（035） */
  leaves: readonly LeavePeriod[]
  /** 住民税の 12 か月分（年度ごと。035）。無い年度は residentTaxJune / residentTaxMonthly を使う */
  residentTaxTable: ResidentTaxTable
  /** フリガナ（源泉徴収票・給与支払報告書。040） */
  nameKana: string | null
  /** 性別（賃金台帳。040） */
  gender: Gender | null
  /** 住所（源泉徴収票・支払調書。040） */
  address: string | null
  /** 入社日・退職日（源泉徴収票の中途就職・中途退職。040） */
  hiredOn: string | null
  retiredOn: string | null
  /** 住民税の納付先の市区町村（納付一覧。040） */
  residentCity: string | null
}

export const EMPTY_PAYROLL_PROFILE: PayrollProfile = {
  employmentType: null,
  registrationNumber: null,
  tradeName: null,
  birthDate: null,
  socialInsurance: false,
  healthPrefecture: null,
  employmentInsurance: false,
  standardMonthly: null,
  withholdingColumn: 'kou',
  dependents: 0,
  residentTaxJune: 0,
  residentTaxMonthly: 0,
  contractWithholding: 'none',
  isOfficer: false,
  nonResident: false,
  commute: EMPTY_COMMUTE,
  socialAcquiredOn: null,
  socialLostOn: null,
  standardHistory: [],
  leaves: [],
  residentTaxTable: {},
  nameKana: null,
  gender: null,
  address: null,
  hiredOn: null,
  retiredOn: null,
  residentCity: null,
}

export interface PayrollInput {
  kind: 'salary' | 'contract'
  /** 支給（報酬）の総額。通勤手当を含む */
  gross: number
  /** うち非課税の通勤手当（雇用のみ） */
  commute: number
  /** 'YYYY-MM-DD'。料率・税額表・住民税の月を選ぶのに使う */
  payDate: string | null
  /** 明細の対象月（賃金の締めの月）。雇用保険の年度に使う */
  year: number
  month: number
  /** 勤怠の出勤日数（丙欄の 1 日あたりの額を出すのに使う。040） */
  workDays?: number | null
}

export interface PayrollLine {
  name: string
  amount: number
  /** 行の種類（041） */
  category: DeductionCategory
}

export type PayrollResult =
  | {
      ok: true
      /** 控除の行（0 円の項目は入れない） */
      deductions: PayrollLine[]
      /** 計算の根拠（画面に出して確かめてもらう） */
      basis: string[]
      /** 注意（自動で出せなかった項目など） */
      warnings: string[]
      /** 自動で入れる行の名前（画面がもう一度計算するとき、この名前の行を置き換える。サーバーが付ける。ADR 0043） */
      autoNames?: readonly string[]
    }
  | { ok: false; message: string }

/** 自動で入れる控除の行の名前。もう一度計算したとき、この名前の行だけを置き換える。 */
export const AUTO_DEDUCTION_NAMES = [
  '健康保険料',
  '介護保険料',
  '子ども・子育て支援金',
  '厚生年金保険料',
  '雇用保険料',
  '所得税',
  '住民税',
  '源泉徴収税',
] as const

/** 自動で入れる控除の行の名前（上の名前と、追加の法定控除（ADR 0043）の名前） */
export function autoDeductionNames(): string[] {
  return [...new Set<string>([...AUTO_DEDUCTION_NAMES, ...EXTRA_DEDUCTION_RULES.map((rule) => rule.name)])]
}

// ---------------------------------------------------------------------------
// 端数処理
// ---------------------------------------------------------------------------

/** num / den を「50 銭以下切り捨て・50 銭超切り上げ」で円にする（num, den は正の整数）。 */
export function roundInsurance(num: number, den: number): number {
  const quotient = Math.floor(num / den)
  const remainder = num - quotient * den
  return remainder * 2 <= den ? quotient : quotient + 1
}

// ---------------------------------------------------------------------------
// 年齢（保険の資格）
// ---------------------------------------------------------------------------

interface YearMonth {
  year: number
  month: number
}

export function parseDate(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** 誕生日から age 歳になった日（誕生日の前日 = 年齢到達日）の年月。 */
function reachMonth(birth: string, age: number, dayBefore: boolean): number | null {
  const parsed = parseDate(birth)
  if (parsed === null) return null
  const date = new Date(Date.UTC(parsed.year + age, parsed.month - 1, parsed.day))
  // 2/29 生まれは、平年の誕生日を 3/1 として扱う（前日は 2/28 = 法令の扱い）
  if (date.getUTCMonth() !== parsed.month - 1) date.setUTCDate(0)
  if (dayBefore) date.setUTCDate(date.getUTCDate() - 1)
  return monthIndex(date.getUTCFullYear(), date.getUTCMonth() + 1)
}

export interface InsuranceStatus {
  health: boolean
  care: boolean
  pension: boolean
}

/**
 * 保険料の対象月に、どの保険料がかかるか。
 *   介護保険: 40 歳到達日（誕生日の前日）の月から、65 歳到達日の月の前月まで
 *   厚生年金: 70 歳到達日の月の前月まで
 *   健康保険: 75 歳の誕生日の月の前月まで（後期高齢者医療へ移る）
 */
export function insuranceStatus(birthDate: string | null, premium: YearMonth): InsuranceStatus {
  if (birthDate === null) return { health: true, care: false, pension: true }
  const target = monthIndex(premium.year, premium.month)
  const care40 = reachMonth(birthDate, 40, true)
  const care65 = reachMonth(birthDate, 65, true)
  const pension70 = reachMonth(birthDate, 70, true)
  const health75 = reachMonth(birthDate, 75, false)
  if (care40 === null || care65 === null || pension70 === null || health75 === null) {
    return { health: true, care: false, pension: true }
  }
  const health = target < health75
  return {
    health,
    care: health && target >= care40 && target < care65,
    pension: target < pension70,
  }
}

// ---------------------------------------------------------------------------
// 標準報酬月額
// ---------------------------------------------------------------------------

/** 報酬月額から健康保険の標準報酬月額を引く。 */
export function standardMonthlyOf(remuneration: number): number {
  let value = HEALTH_GRADES[0]![0]
  for (const [grade, lower] of HEALTH_GRADES) {
    if (remuneration >= lower) value = grade
  }
  return value
}

export function isStandardMonthly(value: number): boolean {
  return STANDARD_MONTHLY_VALUES.includes(value)
}

export function pensionStandardOf(healthStandard: number): number {
  return Math.min(PENSION_STANDARD_MAX, Math.max(PENSION_STANDARD_MIN, healthStandard))
}

// ---------------------------------------------------------------------------
// 料率を選ぶ
// ---------------------------------------------------------------------------

function inPeriod(
  period: { from: YearMonth; to: YearMonth },
  target: YearMonth,
): boolean {
  const index = monthIndex(target.year, target.month)
  return (
    index >= monthIndex(period.from.year, period.from.month) &&
    index <= monthIndex(period.to.year, period.to.month)
  )
}

/** % の数値（9.85 など）を 10 万分率の整数にする。小数第 3 位まで。 */
export function percentToRate(percent: number): number {
  return Math.round(percent * 1000)
}

export function formatRate(rate: number): string {
  return `${(rate / 1000).toFixed(3).replace(/\.?0+$/, '')}%`
}

export function formatMonth(target: YearMonth): string {
  return `${target.year}年${target.month}月分`
}

function previousMonth(target: YearMonth): YearMonth {
  return target.month === 1
    ? { year: target.year - 1, month: 12 }
    : { year: target.year, month: target.month - 1 }
}

// ---------------------------------------------------------------------------
// 健康保険・介護保険・子ども・子育て支援金（月の給与と賞与で同じ）
// ---------------------------------------------------------------------------

export type HealthRates =
  | { ok: true; health: number; care: number; support: number; basis: string[]; warnings: string[] }
  | { ok: false; message: string }

/** 保険料の対象月の料率を選ぶ。needCare は介護保険の対象（40〜64 歳）か */
export function selectHealthRates(
  premium: YearMonth,
  profile: PayrollProfile,
  company: PayrollCompany,
  needCare: boolean,
): HealthRates {
  const basis: string[] = []
  const warnings: string[] = []
  let health: number
  let care: number
  // 協会けんぽの都道府県は、個人の設定（加入している事業所）があればそれ、無ければ会社の設定
  const kyokaiPrefecture = profile.healthPrefecture ?? company.prefecture
  if (company.healthRatePercent !== null) {
    if (profile.healthPrefecture !== null) {
      warnings.push('健康保険組合の料率で計算しました（個人の都道府県は、協会けんぽのときだけ使います）。')
    }
    health = percentToRate(company.healthRatePercent)
    care = percentToRate(company.careRatePercent ?? 0)
    basis.push(`健康保険組合の料率 ${formatRate(health)}（介護 ${formatRate(care)}）`)
    if (needCare && company.careRatePercent === null) {
      return { ok: false, message: '健康保険組合の介護保険料率が未設定です（会社設定 →「給与」のタブ）。' }
    }
  } else if (kyokaiPrefecture !== null) {
    const healthRow = KYOKAI_HEALTH_RATES.find((item) => inPeriod(item, premium))
    const careRow = KYOKAI_CARE_RATES.find((item) => inPeriod(item, premium))
    if (healthRow === undefined || careRow === undefined) {
      return {
        ok: false,
        message: `${formatMonth(premium)}の健康保険料率がまだ登録されていません。今回は控除を手で入れてください。`,
      }
    }
    health = healthRow.rates[kyokaiPrefecture]
    care = careRow.rate
    basis.push(
      `協会けんぽ ${PREFECTURE_LABELS[kyokaiPrefecture]}${profile.healthPrefecture !== null ? '（個人の設定）' : ''} ${formatRate(health)}（介護 ${formatRate(care)}）`,
    )
  } else {
    return { ok: false, message: '健康保険の都道府県（または組合の料率）が未設定です（会社設定 →「給与」のタブ）。' }
  }

  let support = 0
  if (monthIndex(premium.year, premium.month) >= monthIndex(CHILD_SUPPORT_START.year, CHILD_SUPPORT_START.month)) {
    const supportRow = CHILD_SUPPORT_RATES.find((item) => inPeriod(item, premium))
    if (supportRow === undefined) {
      return {
        ok: false,
        message: `${formatMonth(premium)}の子ども・子育て支援金率がまだ登録されていません。今回は控除を手で入れてください。`,
      }
    }
    support = supportRow.rate
    basis.push(`子ども・子育て支援金 ${formatRate(support)}`)
  }
  return { ok: true, health, care, support, basis, warnings }
}

/**
 * 本人負担の額。合算した率で端数処理し、前の項目を引いて各項目にする
 * （健康保険 → ＋子ども・子育て支援金 → ＋介護保険。合計が料率の合算と一致する）。
 */
export function healthParts(
  base: number,
  rates: { health: number; care: number; support: number },
  withCare: boolean,
): { health: number; support: number; care: number; total: number } {
  const half = (rate: number): number => roundInsurance(base * rate, RATE_UNIT * 2)
  const health = half(rates.health)
  const withSupport = half(rates.health + rates.support)
  const total = withCare ? half(rates.health + rates.support + rates.care) : withSupport
  return { health, support: withSupport - health, care: total - withSupport, total }
}

// ---------------------------------------------------------------------------
// 所得税
// ---------------------------------------------------------------------------

/** 月額表の甲欄（電子計算機等による計算）。A = 社会保険料等控除後の給与等の金額。 */
export function withholdingKou(amount: number, dependents: number, payYear: number): number | null {
  const table = WITHHOLDING_TABLES.find((item) => item.year === payYear)
  if (table === undefined) return null
  if (amount <= 0) return 0

  const rule = table.employmentDeduction.find(([limit]) => amount <= limit)![1]
  const employmentDeduction =
    'fixed' in rule ? rule.fixed : Math.ceil((amount * rule.percent) / 100) + rule.plus
  const basic = table.basicDeduction.find(([limit]) => amount <= limit)![1]

  const taxable = amount - employmentDeduction - basic - table.perDependent * dependents
  if (taxable <= 0) return 0

  const [, rate, minus] = table.brackets.find(([limit]) => taxable <= limit)!
  // 税額 = B × 率 − 控除額。10 円未満は四捨五入
  const numerator = taxable * rate - minus * RATE_UNIT
  if (numerator <= 0) return 0
  return Math.floor((numerator + 5 * RATE_UNIT) / (10 * RATE_UNIT)) * 10
}

/**
 * 日額表の丙欄。daily = その日の社会保険料等控除後の給与等の金額。
 * 24,000 円以上は「基準額ちょうどの税額 ＋ 超える部分 × 率」（1 円未満切り捨て）。
 * その年の表が無ければ null。
 */
export function withholdingHei(daily: number, payYear: number): number | null {
  const table = HEI_DAILY_TABLES.find((item) => item.year === payYear)
  if (table === undefined) return null
  const amount = Math.max(0, Math.trunc(daily))
  if (amount < 3500) return 0
  if (amount < 24000) return table.steps[Math.floor((amount - 3500) / 100)]!
  let row = table.over[0]!
  for (const item of table.over) {
    if (amount >= item[0]) row = item
  }
  const [base, baseTax, rate] = row
  return baseTax + Math.floor(((amount - base) * rate) / RATE_UNIT)
}

/** 業務委託の源泉徴収税（1 円未満切り捨て）。 */
export function contractWithholding(gross: number, kind: ContractWithholding): number {
  if (gross <= 0) return 0
  switch (kind) {
    case 'none':
      return 0
    case 'fee':
      return gross <= FEE_THRESHOLD
        ? Math.floor((gross * FEE_RATE) / RATE_UNIT)
        : Math.floor(((gross - FEE_THRESHOLD) * FEE_HIGH_RATE) / RATE_UNIT) +
            Math.floor((FEE_THRESHOLD * FEE_RATE) / RATE_UNIT)
    case 'salesperson':
      return gross <= SALESPERSON_DEDUCTION
        ? 0
        : Math.floor(((gross - SALESPERSON_DEDUCTION) * FEE_RATE) / RATE_UNIT)
  }
}

/**
 * 保険のチェックが入っていないために計算しなかった控除を知らせる（2026-10-25 利用者の指摘
 * 「所得税は自動なのに年金や保険が手動になっている」。個人の設定でチェックが外れていると、
 * 黙って 0 円になっていた）。
 */
export function coverageWarnings(profile: PayrollProfile): string[] {
  const warnings: string[] = []
  if (!profile.socialInsurance) {
    warnings.push(
      'この方は個人の給与設定で「社会保険に入っている」にチェックが無いため、健康保険料・厚生年金保険料は計算していません。入っている方は、給与明細 →「個人」でチェックを入れ、標準報酬月額を選んでから計算し直してください。',
    )
  }
  if (!profile.employmentInsurance && !profile.isOfficer) {
    warnings.push(
      'この方は個人の給与設定で「雇用保険に入っている」にチェックが無いため、雇用保険料は計算していません。週 20 時間以上働く方は、給与明細 →「個人」でチェックを入れてから計算し直してください。',
    )
  }
  return warnings
}

// ---------------------------------------------------------------------------
// 本体
// ---------------------------------------------------------------------------

export function calculatePayroll(
  input: PayrollInput,
  profile: PayrollProfile,
  company: PayrollCompany,
): PayrollResult {
  const gross = Math.trunc(input.gross)
  const commute = Math.trunc(input.commute)
  if (!Number.isFinite(gross) || gross <= 0) {
    return { ok: false, message: '総額を入れてください。' }
  }

  const deductions: PayrollLine[] = []
  const basis: string[] = []
  const warnings: string[] = []
  const push = (name: string, amount: number): void => {
    if (amount > 0) deductions.push({ name, amount, category: inferDeductionCategory(name) })
  }

  // ---- 業務委託 ----
  if (input.kind === 'contract') {
    const tax = contractWithholding(gross, profile.contractWithholding)
    push('源泉徴収税', tax)
    basis.push(`源泉徴収: ${CONTRACT_WITHHOLDING_TEXT[profile.contractWithholding]}`)
    if (profile.contractWithholding === 'none') {
      warnings.push(
        'この方の源泉徴収は「しない」になっています。必要な場合はメンバーの給与設定で区分を選んでください。',
      )
    }
    return { ok: true, deductions, basis, warnings }
  }

  // ---- 雇用 ----
  if (commute < 0 || commute > gross) {
    return { ok: false, message: '通勤手当は 0 円以上、総額以下にしてください。' }
  }
  const pay = input.payDate === null ? null : parseDate(input.payDate)
  if (pay === null) {
    return {
      ok: false,
      message: '支払日を入れてください（料率・税額表・住民税の月を選ぶのに使います）。',
    }
  }
  const payMonth: YearMonth = { year: pay.year, month: pay.month }
  const premium = company.collection === 'next_month' ? previousMonth(payMonth) : payMonth

  warnings.push(...coverageWarnings(profile))

  // 1. 社会保険料
  let social = 0
  // 追加の法定控除（ADR 0043）に使う。どの保険に入っているか、標準の額
  let healthInsured = false
  let pensionInsured = false
  let employmentInsured = false
  let standardBase: number | null = null
  const membership = profile.socialInsurance
    ? socialMembership(premium, profile.socialAcquiredOn, profile.socialLostOn)
    : null
  const leave = membership !== null && membership.covered ? leaveExemption(premium, profile.leaves) : null
  if (membership !== null && !membership.covered) {
    basis.push(`${formatMonth(premium)}: ${membership.reason}`)
  } else if (leave !== null) {
    basis.push(
      `${formatMonth(premium)}: ${LEAVE_KIND_LABELS[leave.kind]}（${leave.startsOn}〜${leave.endsOn ?? ''}）のため、社会保険料は免除です（雇用保険料はかかります）`,
    )
  }
  if (membership !== null && membership.covered && membership.note !== null) warnings.push(membership.note)
  if (profile.socialInsurance && profile.socialLostOn !== null && company.collection === 'next_month') {
    const lost = parseDate(profile.socialLostOn)
    if (lost !== null && monthIndex(payMonth.year, payMonth.month) >= monthIndex(lost.year, lost.month) - 1) {
      warnings.push(
        `資格喪失日（${profile.socialLostOn}）が近い支払です。翌月徴収の会社は、最後の給与で前月分と当月分の 2 か月分の保険料を引くことがあります（かかるのは喪失日の月の前月分まで）。必要なら行を直してください。`,
      )
    }
  }
  if (profile.socialInsurance && membership !== null && membership.covered && leave === null) {
    const status = insuranceStatus(profile.birthDate, premium)
    if (profile.birthDate === null) {
      warnings.push('生年月日が未登録のため、介護保険料（40〜64 歳）は計算していません。')
    }

    const history = standardFor(premium, profile.standardHistory)
    const registered = history?.amount ?? profile.standardMonthly
    const standard = registered ?? standardMonthlyOf(gross)
    standardBase = standard
    basis.push(
      history !== null
        ? `標準報酬月額 ${YEN.format(standard)} 円（${history.from.year}年${history.from.month}月から・${STANDARD_REASON_LABELS[history.reason]}）`
        : registered !== null
          ? `標準報酬月額 ${YEN.format(standard)} 円（登録値）`
          : `標準報酬月額 ${YEN.format(standard)} 円（未登録のため、この月の総額から仮に決めました）`,
    )
    if (registered === null) {
      warnings.push(
        '標準報酬月額が未登録です。決定通知書（資格取得時・定時決定）の額をメンバーの給与設定に登録してください。',
      )
    }
    basis.push(
      `社会保険料は ${formatMonth(premium)}（${company.collection === 'next_month' ? '翌月徴収' : '当月徴収'}）`,
    )

    if (status.health) {
      const rates = selectHealthRates(premium, profile, company, status.care)
      if (!rates.ok) return rates
      basis.push(...rates.basis)
      warnings.push(...rates.warnings)

      const parts = healthParts(standard, rates, status.care)
      push('健康保険料', parts.health)
      push('子ども・子育て支援金', parts.support)
      push('介護保険料', parts.care)
      social += parts.total
      healthInsured = true
      if (status.care) basis.push('介護保険の対象（40〜64 歳）')
    } else {
      basis.push('75 歳以上のため健康保険料はかかりません（後期高齢者医療）')
    }

    if (status.pension) {
      pensionInsured = true
      const pensionStandard = pensionStandardOf(standard)
      const pensionAmount = roundInsurance(pensionStandard * PENSION_RATE, RATE_UNIT * 2)
      push('厚生年金保険料', pensionAmount)
      social += pensionAmount
      basis.push(`厚生年金 ${formatRate(PENSION_RATE)}（標準報酬月額 ${YEN.format(pensionStandard)} 円）`)
    } else {
      basis.push('70 歳以上のため厚生年金保険料はかかりません')
    }
  }

  // 2. 雇用保険料（賃金の締めの月が属する年度）。役員はかからない
  if (profile.isOfficer) {
    basis.push('役員のため雇用保険料はかかりません')
    if (profile.employmentInsurance) {
      warnings.push(
        '役員として登録されていますが「雇用保険に入っている」にもチェックがあります。兼務役員（労働者としての部分がある）なら役員のチェックを外してください。',
      )
    }
  } else if (profile.employmentInsurance) {
    const fiscalYear = input.month >= 4 ? input.year : input.year - 1
    const table = EMPLOYMENT_RATES.find((item) => item.fiscalYear === fiscalYear)
    if (table === undefined) {
      return {
        ok: false,
        message: `${fiscalYear}年度の雇用保険料率がまだ登録されていません。今月は控除を手で入れてください。`,
      }
    }
    const rate = table.rates[company.employmentBusiness]
    const amount = roundInsurance(gross * rate, RATE_UNIT)
    push('雇用保険料', amount)
    social += amount
    employmentInsured = true
    basis.push(`雇用保険 ${formatRate(rate)}（${fiscalYear}年度・総額 ${YEN.format(gross)} 円に対して）`)
  }

  // 2-2. 追加の法定控除（表が空なら何もしない。ADR 0043）
  const extra = extraDeductionsFor({
    rules: EXTRA_DEDUCTION_RULES,
    month: premium,
    insured: { health: healthInsured, pension: pensionInsured, employment: employmentInsured },
    standard: standardBase,
    gross,
  })
  deductions.push(...extra.lines)
  social += extra.socialAmount
  basis.push(...extra.basis)

  // 3. 所得税（支払日の年の税額表）。通勤手当は非課税限度額までを除く
  const limit = commuteLimit(profile.commute, input.payDate!)
  if (!limit.ok) return { ok: false, message: limit.message }
  const nonTaxableCommute = Math.min(commute, limit.limit)
  if (commute > 0) {
    basis.push(`通勤手当の非課税限度額 ${YEN.format(limit.limit)} 円（${limit.note}）`)
    if (commute > nonTaxableCommute) {
      basis.push(`通勤手当のうち限度額を超える ${YEN.format(commute - nonTaxableCommute)} 円は所得税の対象にしました`)
    }
  }
  const taxable = gross - nonTaxableCommute - social
  if (profile.nonResident) {
    const base = gross - nonTaxableCommute
    push('所得税', Math.floor((Math.max(0, base) * NON_RESIDENT_RATE) / RATE_UNIT))
    basis.push(`所得税 非居住者 20.42%（${YEN.format(Math.max(0, base))} 円に対して。社会保険料は差し引きません）`)
  } else if (profile.withholdingColumn === 'kou') {
    const tax = withholdingKou(taxable, profile.dependents, pay.year)
    if (tax === null) {
      return {
        ok: false,
        message: `${pay.year}年分の源泉徴収税額表がまだ登録されていません。今月は所得税を手で入れてください。`,
      }
    }
    push('所得税', tax)
    basis.push(
      `所得税 ${pay.year}年分 甲欄・扶養親族等 ${profile.dependents} 人（社会保険料等控除後 ${YEN.format(Math.max(0, taxable))} 円）`,
    )
  } else if (profile.withholdingColumn === 'hei') {
    // 丙欄: 社会保険料等控除後の金額を出勤日数で割って 1 日あたりの額にし（1 円未満切り捨て）、
    // 日額表の丙欄で 1 日分の税額を出して日数を掛ける
    const days = input.workDays ?? null
    if (days === null || !Number.isInteger(days) || days <= 0) {
      warnings.push(
        '丙欄の所得税は、勤怠の「出勤日数」（1 以上の整数）を入れると計算できます。出勤日数を入れて計算し直すか、日額表の丙欄を見て「所得税」の行を足してください。',
      )
    } else {
      const daily = Math.floor(Math.max(0, taxable) / days)
      const perDay = withholdingHei(daily, pay.year)
      if (perDay === null) {
        return {
          ok: false,
          message: `${pay.year}年分の日額表（丙欄）がまだ登録されていません。今月は所得税を手で入れてください。`,
        }
      }
      push('所得税', perDay * days)
      basis.push(
        `所得税 ${pay.year}年分 日額表の丙欄（社会保険料等控除後 ${YEN.format(Math.max(0, taxable))} 円 ÷ 出勤日数 ${days} 日 ＝ 1 日 ${YEN.format(daily)} 円 → 1 日 ${YEN.format(perDay)} 円 × ${days} 日）`,
      )
      warnings.push(
        '丙欄は、日によって給与の額が違うと、日ごとに日額表を引いた合計と少し違うことがあります。日ごとの額が違うときは「所得税」の行を確かめてください。',
      )
    }
    const hired = profile.hiredOn === null ? null : parseDate(profile.hiredOn)
    if (hired !== null) {
      const limit = new Date(Date.UTC(hired.year, hired.month - 1 + 2, hired.day))
      if (new Date(Date.UTC(pay.year, pay.month - 1, pay.day)) > limit) {
        warnings.push(
          `入社日（${profile.hiredOn}）から 2 か月を超えて払う給与です。続けて 2 か月を超えて雇った部分は丙欄を使えず、甲欄（扶養控除等申告書を出している）か乙欄になります。個人の給与設定を確かめてください。`,
        )
      }
    }
  } else if (taxable < OTSU_SIMPLE_LIMIT) {
    push('所得税', Math.floor((Math.max(0, taxable) * OTSU_SIMPLE_RATE) / RATE_UNIT))
    basis.push(`所得税 乙欄 3.063%（社会保険料等控除後 ${YEN.format(Math.max(0, taxable))} 円）`)
  } else {
    warnings.push(
      `乙欄の所得税は自動で出せる範囲（社会保険料等控除後 ${YEN.format(OTSU_SIMPLE_LIMIT)} 円未満）を超えています。月額表の乙欄を見て「所得税」の行を足してください（社会保険料等控除後 ${YEN.format(taxable)} 円）。`,
    )
  }

  // 4. 住民税（12 か月の表があればその月の額、無ければ 6 月分 / 7 月〜翌 5 月分）
  const slot = residentTaxSlot(payMonth)
  const months = profile.residentTaxTable[String(slot.fiscalYear)]
  const fromTable = months !== undefined && months.length === 12 ? months[slot.index] : undefined
  const resident = fromTable ?? (pay.month === 6 ? profile.residentTaxJune : profile.residentTaxMonthly)
  push('住民税', resident)
  if (resident > 0) {
    basis.push(
      fromTable !== undefined
        ? `住民税 ${slot.fiscalYear}年度の表の ${pay.month} 月分`
        : `住民税 ${pay.month === 6 ? '6 月分' : '7 月〜翌 5 月分'}の登録額`,
    )
  }

  return { ok: true, deductions, basis, warnings }
}

const CONTRACT_WITHHOLDING_TEXT: Record<ContractWithholding, string> = {
  none: 'しない',
  fee: '報酬・料金（10.21%、100 万円を超える部分は 20.42%）',
  salesperson: '外交員報酬（12 万円を引いた残りの 10.21%）',
}
