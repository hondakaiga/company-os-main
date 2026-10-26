/**
 * 年末調整（純粋関数。2026-10-26・ADR 0026）。
 *
 * 【利用者の指示 2026-10-26】範囲に「年末調整と源泉徴収票」を選択。
 *
 * 【計算の順】（国税庁「年末調整のしかた」の源泉徴収簿の欄。丸数字は欄の番号）
 *   ⑦ 給与・賞与の総額（所得税の対象。前の勤務先の分を足す）　⑧ 徴収した税額
 *   ⑨ 給与所得控除後の金額（660 万円以上は算式・1 円未満切り捨て。未満は年調給与額で 4,000 円刻み）
 *   ⑩ 所得金額調整控除（850 万円超で、本人が特別障害者・23 歳未満の扶養親族・特別障害者の配偶者や扶養親族。1 円未満切り上げ）
 *   ⑪ ＝ ⑨ − ⑩（＝ 給与所得の金額）
 *   ⑫〜⑳ 所得控除（社会保険料・小規模企業共済等・生命保険料・地震保険料・配偶者（特別）・特定親族特別・扶養と障害者等・基礎）
 *   ㉒ 課税給与所得金額（1,000 円未満切り捨て）　㉓ 算出所得税額（速算表）
 *   ㉔ 住宅借入金等特別控除（算出所得税額まで）　㉕ 年調所得税額
 *   ㉖ 年調年税額 ＝ ㉕ × 102.1%（100 円未満切り捨て）　㉗ 過不足 ＝ ㉖ − ⑧
 *
 * 【年齢は 12 月 31 日で】
 *   法律の年齢は誕生日の前日に 1 つ上がるため、「12 月 31 日に N 歳以上」は「(年 − N + 1) 年 1 月 1 日以前の生まれ」。
 *
 * 【このアプリが決めないこと】
 *   申告書の内容が正しいか（扶養親族の所得の見積り・保険料の証明書・住宅ローンの控除額）は、
 *   本人が出した申告書と証明書類で会社が確かめる。ここは申告書の数字から計算するだけ。
 *   住宅借入金等特別控除は、申告書の「控除額」の欄の額をそのまま使う（ここで再計算しない）。
 */

import { z } from 'zod'

import type { ItemCategory } from '@/modules/payslips/domain/item-category'

import { YEAR_END_COLLECT_NAME, YEAR_END_REFUND_NAME } from './ledger'
import { YEAR_END_TABLES, type YearEndTable } from './rates'

// ---------------------------------------------------------------------------
// 申告内容（year_end_adjustments.declaration）
// ---------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/
const money = z.number().int().min(0).max(1_000_000_000)

export const DISABILITIES = ['none', 'general', 'special', 'special_cohabiting'] as const
export type Disability = (typeof DISABILITIES)[number]
export const DISABILITY_LABELS: Record<Disability, string> = {
  none: '当てはまらない',
  general: '障害者',
  special: '特別障害者',
  special_cohabiting: '同居特別障害者',
}

export const WIDOW_KINDS = ['none', 'widow', 'single_parent'] as const
export type WidowKind = (typeof WIDOW_KINDS)[number]
export const WIDOW_LABELS: Record<WidowKind, string> = {
  none: '当てはまらない',
  widow: '寡婦',
  single_parent: 'ひとり親',
}

const relativeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kana: z.string().trim().max(100).default(''),
  relation: z.string().trim().max(20).default(''),
  birthDate: z.string().regex(DATE),
  /** 本年の合計所得金額の見積額（給与だけなら、給与の収入 − 給与所得控除） */
  income: money.default(0),
  disability: z.enum(DISABILITIES).default('none'),
  /** 同居老親等（所得者または配偶者の直系尊属で、同居を常としている 70 歳以上） */
  cohabitingParent: z.boolean().default(false),
  /** 国外に住んでいる（非居住者） */
  nonResident: z.boolean().default(false),
  /** 国外に住む 30〜69 歳: 留学・障害者・38 万円以上の送金のどれかに当たる */
  nonResidentQualified: z.boolean().default(false),
})
export type Relative = z.infer<typeof relativeSchema>

const spouseSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kana: z.string().trim().max(100).default(''),
  birthDate: z.string().regex(DATE),
  income: money.default(0),
  disability: z.enum(DISABILITIES).default('none'),
  nonResident: z.boolean().default(false),
})
export type Spouse = z.infer<typeof spouseSchema>

const previousJobSchema = z.object({
  payer: z.string().trim().min(1).max(100),
  address: z.string().trim().max(200).default(''),
  /** 支払金額（源泉徴収票の「支払金額」） */
  paid: money,
  /** 社会保険料等の金額 */
  social: money.default(0),
  /** 源泉徴収税額 */
  tax: money.default(0),
  retiredOn: z.string().regex(DATE).nullable().default(null),
})
export type PreviousJob = z.infer<typeof previousJobSchema>

export const declarationSchema = z.object({
  /** 本人 */
  disability: z.enum(['none', 'general', 'special']).default('none'),
  widow: z.enum(WIDOW_KINDS).default('none'),
  workingStudent: z.boolean().default(false),
  /** 給与以外の所得の見積額（合計所得金額のうち、この年末調整の給与以外。基礎控除申告書） */
  otherIncome: money.default(0),
  /** 年の途中で退職したが年末調整をする（死亡退職・12 月の給与の後の退職・136 万円以下で再就職しない見込み） */
  retireeAdjust: z.boolean().default(false),
  previousJobs: z.array(previousJobSchema).max(5).default([]),
  spouse: spouseSchema.nullable().default(null),
  /** 扶養親族・特定親族（16 歳未満も入れる。源泉徴収票の人数と障害者控除に使う） */
  relatives: z.array(relativeSchema).max(20).default([]),
  /** 保険料控除申告書（剰余金・割戻金を引いた年間の額） */
  lifeNew: money.default(0),
  lifeOld: money.default(0),
  careMedical: money.default(0),
  pensionNew: money.default(0),
  pensionOld: money.default(0),
  earthquake: money.default(0),
  oldLongTerm: money.default(0),
  /** 申告による社会保険料（国民年金・国民健康保険など。本人が直接払った分） */
  socialDeclared: money.default(0),
  /** うち国民年金保険料等（源泉徴収票の内訳に載せる） */
  nationalPension: money.default(0),
  /** 小規模企業共済等掛金（iDeCo など。本人が直接払った分） */
  smallBusiness: money.default(0),
  /** 住宅借入金等特別控除申告書の「控除額」 */
  housingLoan: money.default(0),
  /** 源泉徴収票の住宅ローンの欄（任意） */
  housingStartedOn: z.string().regex(DATE).nullable().default(null),
  housingBalance: money.default(0),
  /** 摘要（前の勤務先の名前などは自動で入れる。足したい内容） */
  note: z.string().max(500).default(''),
  /** 年末調整の過不足を入れる給与の支払月（通常 12） */
  applyMonth: z.number().int().min(1).max(12).default(12),
})
export type YearEndDeclaration = z.infer<typeof declarationSchema>

export const EMPTY_DECLARATION: YearEndDeclaration = declarationSchema.parse({})

/** DB の値を読む。壊れていれば空の申告として読む（画面が開けなくなるのを避ける。壊れたことは返す） */
export function readDeclaration(value: unknown): { declaration: YearEndDeclaration; broken: boolean } {
  const parsed = declarationSchema.safeParse(value ?? {})
  return parsed.success ? { declaration: parsed.data, broken: false } : { declaration: EMPTY_DECLARATION, broken: true }
}

// ---------------------------------------------------------------------------
// 年齢
// ---------------------------------------------------------------------------

/** 12 月 31 日の時点で age 歳以上か（法律の年齢は誕生日の前日に上がる） */
export function ageAtLeast(birthDate: string, age: number, year: number): boolean {
  return birthDate <= `${year - age + 1}-01-01`
}

// ---------------------------------------------------------------------------
// 控除額の計算
// ---------------------------------------------------------------------------

function tableFor(year: number): YearEndTable | null {
  return YEAR_END_TABLES.find((table) => table.year === year) ?? null
}

/** 給与所得控除後の給与等の金額（年末調整用。国税庁 204.pdf の算式） */
export function employmentIncomeOf(total: number, table: YearEndTable): number {
  if (total < table.zeroBelow) return 0
  if (total < 2191000) return total - table.minimumDeduction
  if (total < 2200000) {
    let value = 0
    for (const [lower, amount] of table.specialRows) {
      if (total >= lower) value = amount
    }
    return value
  }
  if (total < 6600000) {
    // 年調給与額: 2,200,000 円を超える部分を 4,000 円刻みで切り下げる
    const a = total - ((total - 2200000) % 4000)
    return a < 3600000 ? (a * 7) / 10 - 80000 : (a * 8) / 10 - 440000
  }
  if (total < 8500000) return Math.floor((total * 9) / 10) - 1100000
  return total - 1950000
}

function lifeFormulaNew(amount: number): number {
  if (amount <= 20000) return amount
  if (amount <= 40000) return Math.ceil(amount / 2) + 10000
  if (amount <= 80000) return Math.ceil(amount / 4) + 20000
  return 40000
}

function lifeFormulaChild(amount: number): number {
  if (amount <= 30000) return amount
  if (amount <= 60000) return Math.ceil(amount / 2) + 15000
  if (amount <= 120000) return Math.ceil(amount / 4) + 30000
  return 60000
}

function lifeFormulaOld(amount: number): number {
  if (amount <= 25000) return amount
  if (amount <= 50000) return Math.ceil(amount / 2) + 12500
  if (amount <= 100000) return Math.ceil(amount / 4) + 25000
  return 50000
}

/** 新旧の両方があるときは「新だけ」「旧だけ」「合計（上限あり）」の大きい方 */
function combine(newAmount: number, oldAmount: number, newOf: (value: number) => number, cap: number): number {
  const n = newAmount > 0 ? newOf(newAmount) : 0
  const o = oldAmount > 0 ? lifeFormulaOld(oldAmount) : 0
  if (newAmount > 0 && oldAmount > 0) return Math.max(n, o, Math.min(n + o, cap))
  return n + o
}

export interface LifeInsuranceDeduction {
  general: number
  careMedical: number
  pension: number
  total: number
}

export function lifeInsuranceDeduction(
  input: Pick<YearEndDeclaration, 'lifeNew' | 'lifeOld' | 'careMedical' | 'pensionNew' | 'pensionOld'>,
  childSpecial: boolean,
): LifeInsuranceDeduction {
  const general = childSpecial
    ? combine(input.lifeNew, input.lifeOld, lifeFormulaChild, 60000)
    : combine(input.lifeNew, input.lifeOld, lifeFormulaNew, 40000)
  const careMedical = input.careMedical > 0 ? lifeFormulaNew(input.careMedical) : 0
  const pension = combine(input.pensionNew, input.pensionOld, lifeFormulaNew, 40000)
  return { general, careMedical, pension, total: Math.min(120000, general + careMedical + pension) }
}

export function earthquakeDeduction(earthquake: number, oldLongTerm: number): number {
  const eq = Math.min(earthquake, 50000)
  const old = oldLongTerm <= 0 ? 0 : oldLongTerm <= 10000 ? oldLongTerm : oldLongTerm <= 20000 ? Math.ceil(oldLongTerm / 2) + 5000 : 15000
  return Math.min(50000, eq + old)
}

/** 算出所得税額の速算表（課税給与所得金額は 1,000 円未満を切り捨てた額） */
export function incomeTaxOf(taxable: number): number {
  if (taxable <= 0) return 0
  if (taxable <= 1950000) return (taxable * 5) / 100
  if (taxable <= 3300000) return (taxable * 10) / 100 - 97500
  if (taxable <= 6950000) return (taxable * 20) / 100 - 427500
  if (taxable <= 9000000) return (taxable * 23) / 100 - 636000
  if (taxable <= 18000000) return (taxable * 33) / 100 - 1536000
  return (taxable * 40) / 100 - 2796000
}

// ---------------------------------------------------------------------------
// 本体
// ---------------------------------------------------------------------------

export interface YearEndInput {
  year: number
  /** この会社の給与・賞与の総額（所得税の対象） */
  paid: number
  /** この会社で徴収した所得税（「所得税」の行の合計。年末調整の行は入れない） */
  withheld: number
  /** この会社の給与から引いた社会保険料等 */
  socialPayroll: number
  declaration: YearEndDeclaration
  /** 個人の給与の設定 */
  column: 'kou' | 'otsu' | 'hei'
  nonResident: boolean
  /** 退職日（その年に辞めた人の判定） */
  retiredOn: string | null
}

export interface YearEndCounts {
  /** 控除対象配偶者（源泉徴収票の「有」） */
  spouse: boolean
  spouseElderly: boolean
  specific: number
  elderly: number
  /** うち同居老親等 */
  elderlyCohabiting: number
  other: number
  /** 特定親族特別控除の対象 */
  specificRelative: number
  under16: number
  /** 障害者（本人を除く） */
  disabledSpecial: number
  disabledSpecialCohabiting: number
  disabledOther: number
  nonResidentRelatives: number
}

export type RelativeKind = 'specific' | 'elderly' | 'elderly_cohabiting' | 'other' | 'under16' | 'specific_relative' | 'none'

/** 源泉徴収票の欄に載せる家族（申告内容と区分） */
export interface ListedRelative {
  name: string
  kana: string
  kind: RelativeKind
  nonResident: boolean
}

export interface YearEndResult {
  year: number
  /** ⑦ 給与・賞与の総額（前の勤務先を含む） */
  paid: number
  /** ⑧ 徴収した税額（前の勤務先を含む） */
  withheld: number
  /** ⑨ */
  employmentIncome: number
  /** ⑩ */
  incomeAdjustment: number
  /** ⑪ 給与所得の金額 */
  afterAdjustment: number
  /** 本人の合計所得金額（⑪ ＋ 給与以外の所得） */
  totalIncome: number
  /** ⑫ 給与からの社会保険料等（前の勤務先を含む） */
  socialPayroll: number
  /** ⑬ ⑭ */
  socialDeclared: number
  smallBusiness: number
  /** ⑮ ⑯ */
  life: LifeInsuranceDeduction
  earthquake: number
  /** ⑰ 配偶者控除・配偶者特別控除 */
  spouseDeduction: number
  spouseKind: 'none' | 'spouse' | 'special'
  /** ⑱ */
  specificRelativeDeduction: number
  /** ⑲ 扶養控除と障害者・寡婦・ひとり親・勤労学生 */
  dependentDeduction: number
  disabilityDeduction: number
  widowDeduction: number
  workingStudentDeduction: number
  /** ⑳ */
  basic: number
  /** ㉑ */
  totalDeductions: number
  /** ㉒ */
  taxableIncome: number
  /** ㉓ */
  computedTax: number
  /** ㉔ 実際に引いた額と、申告書の額 */
  housingLoanApplied: number
  housingLoanDeclared: number
  /** ㉕ */
  annualIncomeTax: number
  /** ㉖ 復興特別所得税を含む年税額 */
  annualTax: number
  /** ㉗ 過不足（＋は不足＝徴収、−は超過＝還付） */
  difference: number
  counts: YearEndCounts
  /** 家族の区分（源泉徴収票の氏名の欄） */
  relatives: ListedRelative[]
  /** 本人の区分（源泉徴収票の欄。控除が付いたものだけ） */
  self: { disability: 'none' | 'general' | 'special'; widow: WidowKind; workingStudent: boolean }
  /** 計算に使った前提（画面に出す） */
  notes: string[]
  warnings: string[]
}

export type YearEndOutcome =
  | { ok: true; result: YearEndResult }
  | { ok: false; reason: 'not_target'; message: string }
  | { ok: false; reason: 'no_table'; message: string }

/** 年末調整の対象か。対象でなければ理由を返す */
export function yearEndExclusion(input: Pick<YearEndInput, 'year' | 'column' | 'nonResident' | 'retiredOn' | 'declaration'> & { paid: number }): string | null {
  if (input.column === 'otsu') return '乙欄（扶養控除等申告書を出していない・2 か所目の勤務先）の人は、年末調整をしません（本人が確定申告をします）。'
  if (input.column === 'hei') return '丙欄（日雇い・短期の雇用）の人は、年末調整をしません。'
  if (input.nonResident) return '非居住者は、年末調整をしません。'
  if (input.paid > 20000000) return '本年の給与の総額が 2,000 万円を超える人は、年末調整をしません（本人が確定申告をします）。'
  if (input.retiredOn !== null && input.retiredOn < `${input.year}-12-31` && input.retiredOn >= `${input.year}-01-01` && !input.declaration.retireeAdjust) {
    return '年の途中で退職した人は、原則として年末調整をしません（退職者の源泉徴収票を渡し、本人が確定申告をします）。死亡退職・12 月の給与の後の退職・本年の給与が 136 万円以下で再就職しない見込みの人は、申告内容の「退職したが年末調整をする」に印を付けてください。'
  }
  return null
}

export function calculateYearEnd(input: YearEndInput): YearEndOutcome {
  const table = tableFor(input.year)
  if (table === null) {
    return { ok: false, reason: 'no_table', message: `${input.year}年分の年末調整の表がまだ登録されていません。` }
  }
  const d = input.declaration
  const notes: string[] = []
  const warnings: string[] = []

  const previousPaid = d.previousJobs.reduce((acc, job) => acc + job.paid, 0)
  const paid = input.paid + previousPaid
  const withheld = input.withheld + d.previousJobs.reduce((acc, job) => acc + job.tax, 0)
  const socialPayroll = input.socialPayroll + d.previousJobs.reduce((acc, job) => acc + job.social, 0)

  const exclusion = yearEndExclusion({ ...input, paid })
  if (exclusion !== null) return { ok: false, reason: 'not_target', message: exclusion }
  if (input.retiredOn !== null && d.retireeAdjust && paid > table.retireeAdjustMax) {
    warnings.push(
      `退職した人の年末調整は、死亡退職・12 月の給与の後の退職、または本年の給与が ${(table.retireeAdjustMax / 10000).toLocaleString('ja-JP')} 万円以下で再就職しない見込みの人だけです。当てはまるか確かめてください。`,
    )
  }
  if (previousPaid > 0) notes.push(`前の勤務先の給与 ${previousPaid.toLocaleString('ja-JP')} 円を足しました（前の勤務先の源泉徴収票の額）`)

  const y = input.year
  const dependentMax = table.dependentIncomeMax

  // ---- 扶養親族の区分（12 月 31 日の年齢）----
  const counts: YearEndCounts = {
    spouse: false,
    spouseElderly: false,
    specific: 0,
    elderly: 0,
    elderlyCohabiting: 0,
    other: 0,
    specificRelative: 0,
    under16: 0,
    disabledSpecial: 0,
    disabledSpecialCohabiting: 0,
    disabledOther: 0,
    nonResidentRelatives: 0,
  }
  let dependentDeduction = 0
  let specificRelativeDeduction = 0
  let disabilityDeduction = 0
  let hasUnder23Dependent = false
  let hasSpecialDisabledFamily = false

  const countDisability = (disability: Disability): void => {
    if (disability === 'general') {
      disabilityDeduction += 270000
      counts.disabledOther += 1
    } else if (disability === 'special') {
      disabilityDeduction += 400000
      counts.disabledSpecial += 1
      hasSpecialDisabledFamily = true
    } else if (disability === 'special_cohabiting') {
      disabilityDeduction += 750000
      counts.disabledSpecial += 1
      counts.disabledSpecialCohabiting += 1
      hasSpecialDisabledFamily = true
    }
  }

  const listed: ListedRelative[] = []
  const list = (relative: Relative, kind: RelativeKind): void => {
    listed.push({ name: relative.name, kana: relative.kana, kind, nonResident: relative.nonResident })
  }
  for (const relative of d.relatives) {
    const age16 = ageAtLeast(relative.birthDate, 16, y)
    const age19 = ageAtLeast(relative.birthDate, 19, y)
    const age23 = ageAtLeast(relative.birthDate, 23, y)
    const age30 = ageAtLeast(relative.birthDate, 30, y)
    const age70 = ageAtLeast(relative.birthDate, 70, y)
    // 国外に住む 30〜69 歳は、留学・障害者・38 万円以上の送金のどれかに当たる人だけ控除の対象
    const abroadExcluded = relative.nonResident && age30 && !age70 && !relative.nonResidentQualified

    if (relative.income <= dependentMax) {
      // 扶養親族（16 歳未満を含む）。障害者控除は 16 歳未満にも使える
      if (!age23) hasUnder23Dependent = true
      if (abroadExcluded) {
        warnings.push(`${relative.name} さん: 国外に住む 30〜69 歳で、留学・障害者・38 万円以上の送金のどれにも当たらないため、扶養控除の対象にしていません。`)
        list(relative, 'none')
        continue
      }
      countDisability(relative.disability)
      if (relative.nonResident) counts.nonResidentRelatives += 1
      if (!age16) {
        counts.under16 += 1
        list(relative, 'under16')
        continue
      }
      if (age70) {
        counts.elderly += 1
        if (relative.cohabitingParent) {
          counts.elderlyCohabiting += 1
          dependentDeduction += 580000
          list(relative, 'elderly_cohabiting')
        } else {
          dependentDeduction += 480000
          list(relative, 'elderly')
        }
      } else if (age19 && !age23) {
        counts.specific += 1
        dependentDeduction += 630000
        list(relative, 'specific')
      } else {
        counts.other += 1
        dependentDeduction += 380000
        list(relative, 'other')
      }
    } else if (age19 && !age23) {
      // 特定親族特別控除（19〜22 歳で、所得が扶養の上限を超え 123 万円以下）
      const row = table.specificRelative.find(([upper]) => relative.income <= upper)
      if (row !== undefined && !abroadExcluded) {
        specificRelativeDeduction += row[1]
        counts.specificRelative += 1
        if (relative.nonResident) counts.nonResidentRelatives += 1
        list(relative, 'specific_relative')
      } else {
        list(relative, 'none')
      }
    } else {
      list(relative, 'none')
    }
  }

  // ---- 配偶者 ----
  const spouse = d.spouse
  const sameLivelihoodSpouse = spouse !== null && spouse.income <= dependentMax
  if (spouse !== null && sameLivelihoodSpouse) {
    // 同一生計配偶者の障害者控除は、本人の所得に関わらず使える
    countDisability(spouse.disability)
    if (spouse.nonResident) counts.nonResidentRelatives += 1
  }
  if (spouse !== null && spouse.disability !== 'none' && !sameLivelihoodSpouse) {
    notes.push('配偶者の所得が同一生計配偶者の上限を超えるため、配偶者の障害者控除は入れていません。')
  }

  // ---- 本人 ----
  if (d.disability === 'general') disabilityDeduction += 270000
  if (d.disability === 'special') disabilityDeduction += 400000

  // ---- 所得金額調整控除 ----
  const employmentIncome = employmentIncomeOf(paid, table)
  const adjustmentTarget =
    d.disability === 'special' || hasUnder23Dependent || (sameLivelihoodSpouse && (spouse!.disability === 'special' || spouse!.disability === 'special_cohabiting')) || hasSpecialDisabledFamily
  const incomeAdjustment =
    paid > 8500000 && adjustmentTarget ? Math.ceil(((Math.min(paid, 10000000) - 8500000) * 10) / 100) : 0
  const afterAdjustment = Math.max(0, employmentIncome - incomeAdjustment)
  const totalIncome = afterAdjustment + d.otherIncome

  // ---- 配偶者控除・配偶者特別控除（本人の合計所得金額 1,000 万円以下）----
  let spouseDeduction = 0
  let spouseKind: YearEndResult['spouseKind'] = 'none'
  if (spouse !== null) {
    const bracket = totalIncome <= 9000000 ? 0 : totalIncome <= 9500000 ? 1 : totalIncome <= 10000000 ? 2 : -1
    const elderly = ageAtLeast(spouse.birthDate, 70, y)
    if (bracket < 0) {
      notes.push('本人の合計所得金額が 1,000 万円を超えるため、配偶者控除・配偶者特別控除はありません。')
    } else if (spouse.income <= dependentMax) {
      spouseDeduction = (elderly ? [480000, 320000, 160000] : [380000, 260000, 130000])[bracket]!
      spouseKind = 'spouse'
      counts.spouse = true
      counts.spouseElderly = elderly
    } else {
      const row = table.spouseSpecial.find(([upper]) => spouse.income <= upper)
      if (row !== undefined) {
        spouseDeduction = row[bracket + 1]!
        spouseKind = 'special'
      }
    }
  }

  // ---- 寡婦・ひとり親・勤労学生 ----
  let widowDeduction = 0
  if (d.widow !== 'none') {
    if (totalIncome > 5000000) {
      warnings.push('本人の合計所得金額が 500 万円を超えるため、寡婦控除・ひとり親控除はありません。')
    } else {
      widowDeduction = d.widow === 'widow' ? 270000 : 350000
    }
  }
  let workingStudentDeduction = 0
  if (d.workingStudent) {
    if (totalIncome > table.workingStudentMax) {
      warnings.push(`本人の合計所得金額が ${table.workingStudentMax.toLocaleString('ja-JP')} 円を超えるため、勤労学生控除はありません。`)
    } else {
      workingStudentDeduction = 270000
    }
  }

  // ---- 保険料 ----
  const childSpecial = table.lifeChildSpecial && hasUnder23Dependent
  if (childSpecial && d.lifeNew > 0) notes.push('23 歳未満の扶養親族がいるため、一般の生命保険料（新）は上限 6 万円の特例で計算しました。')
  const life = lifeInsuranceDeduction(d, childSpecial)
  const earthquake = earthquakeDeduction(d.earthquake, d.oldLongTerm)

  // ---- 基礎控除 ----
  const basic = table.basic.find(([upper]) => totalIncome <= upper)![1]

  const totalDeductions =
    socialPayroll +
    d.socialDeclared +
    d.smallBusiness +
    life.total +
    earthquake +
    spouseDeduction +
    specificRelativeDeduction +
    dependentDeduction +
    disabilityDeduction +
    widowDeduction +
    workingStudentDeduction +
    basic

  const taxableIncome = Math.max(0, Math.floor((afterAdjustment - totalDeductions) / 1000) * 1000)
  const computedTax = incomeTaxOf(taxableIncome)
  const housingLoanApplied = Math.min(d.housingLoan, computedTax)
  if (d.housingLoan > computedTax && d.housingLoan > 0) {
    notes.push(
      `住宅借入金等特別控除 ${d.housingLoan.toLocaleString('ja-JP')} 円のうち、算出所得税額を超える ${(d.housingLoan - computedTax).toLocaleString('ja-JP')} 円は引ききれません（源泉徴収票の「住宅借入金等特別控除可能額」に載せ、住民税で引かれます）。`,
    )
  }
  const annualIncomeTax = computedTax - housingLoanApplied
  const annualTax = Math.floor((annualIncomeTax * 1021) / 100000) * 100

  if (d.spouse !== null && d.spouse.income > 1330000) notes.push('配偶者の合計所得金額が 133 万円を超えるため、配偶者特別控除はありません。')

  return {
    ok: true,
    result: {
      year: y,
      paid,
      withheld,
      employmentIncome,
      incomeAdjustment,
      afterAdjustment,
      totalIncome,
      socialPayroll,
      socialDeclared: d.socialDeclared,
      smallBusiness: d.smallBusiness,
      life,
      earthquake,
      spouseDeduction,
      spouseKind,
      specificRelativeDeduction,
      dependentDeduction,
      disabilityDeduction,
      widowDeduction,
      workingStudentDeduction,
      basic,
      totalDeductions,
      taxableIncome,
      computedTax,
      housingLoanApplied,
      housingLoanDeclared: d.housingLoan,
      annualIncomeTax,
      annualTax,
      difference: annualTax - withheld,
      counts,
      relatives: listed,
      self: {
        disability: d.disability,
        widow: widowDeduction > 0 ? d.widow : 'none',
        workingStudent: workingStudentDeduction > 0,
      },
      notes,
      warnings,
    },
  }
}

/** 確定した結果を DB から読む（形が違えば null） */
export function readYearEndResult(value: unknown): YearEndResult | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Partial<YearEndResult>
  if (typeof record.year !== 'number' || typeof record.annualTax !== 'number' || typeof record.difference !== 'number') return null
  return record as YearEndResult
}

// ---------------------------------------------------------------------------
// 明細から集める額
// ---------------------------------------------------------------------------

export interface YearEndPayroll {
  /** 給与・賞与の総額（所得税の対象の支給） */
  paid: number
  /** 「所得税」の行の合計（年末調整の行は入れない） */
  withheld: number
  /** 社会保険料等の行の合計 */
  socialPayroll: number
  /** 数えた明細の枚数と、うちまだ送っていない枚数 */
  count: number
  unsent: number
}

export function yearEndPayrollOf(
  slips: ReadonlyArray<{
    kind: string
    taxableTotal: number
    sent: boolean
    items: ReadonlyArray<{ section: string; amount: number; category: ItemCategory }>
  }>,
): YearEndPayroll {
  const target = slips.filter((slip) => slip.kind === 'salary' || slip.kind === 'bonus')
  let withheld = 0
  let socialPayroll = 0
  for (const slip of target) {
    for (const item of slip.items) {
      // 所得税は「所得税」の種類の行だけ（年末調整の行は数えない。年税額と比べる額なので）
      if (item.section !== 'deduction') continue
      if (item.category === 'income_tax') withheld += item.amount
      else if (item.category === 'social') socialPayroll += item.amount
    }
  }
  return {
    paid: target.reduce((acc, slip) => acc + slip.taxableTotal, 0),
    withheld,
    socialPayroll,
    count: target.length,
    unsent: target.filter((slip) => !slip.sent).length,
  }
}

/** 過不足を給与明細書に入れる行（0 なら null） */
export function yearEndLineOf(
  difference: number,
): { section: 'earning' | 'deduction'; name: string; amount: number; taxable: boolean; category: 'year_end' } | null {
  if (difference === 0) return null
  return difference < 0
    ? { section: 'earning', name: YEAR_END_REFUND_NAME, amount: -difference, taxable: false, category: 'year_end' }
    : { section: 'deduction', name: YEAR_END_COLLECT_NAME, amount: difference, taxable: true, category: 'year_end' }
}

/** 年末調整の画面で最初に開く年: 1 月は前の年（前の年の年末調整・源泉徴収票の続きをすることが多い） */
export function defaultYearEndYear(today: { year: number; month: number } | null): number {
  const value = today ?? { year: 2026, month: 12 }
  return value.month === 1 ? value.year - 1 : value.year
}

/** 源泉徴収票の交付・給与支払報告書・支払調書の期限（翌年 1 月 31 日。土日なら翌月曜） */
export function filingDeadlineOf(year: number): string {
  const date = new Date(Date.UTC(year + 1, 0, 31))
  const weekday = date.getUTCDay()
  if (weekday === 6) date.setUTCDate(date.getUTCDate() + 2)
  if (weekday === 0) date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}
