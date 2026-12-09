/**
 * 法令値ファイル（rules pack）。ADR 0042。
 *
 * 【なにをするか】
 *   給与の料率・税額表（rates.ts）は期間つきの表で、期間の外では計算を止める。
 *   新しい年度の表は、運営が公開する「法令値ファイル」（リポジトリの rules/payroll-rules-pack.json）で届く。
 *   各社のアプリは毎日それを取りに行き（src/lib/rules-pack/loader.ts）、検証してから、ここで表に足す。
 *   会社の担当者が GitHub や AI を使えなくても、時間が来て計算が止まらないようにするための仕組み。
 *
 * 【安全のための決まり】
 *   - 形・範囲を厳しく検べ、1 か所でも外れたらファイル全体を使わない（半分だけ入れない）
 *   - 同じ期間の行が既にあれば置き換える（年の途中の訂正を届けるため）。無ければ足す
 *   - 確かめた日・期限は、進める向きにしか変えない（期限を過去に戻して警告を消す、は起きない）
 *   - 表は「足す・置き換える」だけで、消さない
 *   - JSON は Infinity を持てないので、上限なしの行は文字列 "Infinity" と書く
 *
 * このファイルはデータの検証と、rates.ts の表への追加だけをする。ネットワークには触れない。
 */

import { z } from 'zod'

import {
  BONUS_RATE_TABLES,
  CHILD_SUPPORT_RATES,
  COMMUTE_VEHICLE_TABLES,
  EMPLOYMENT_EMPLOYER_RATES,
  EMPLOYMENT_RATES,
  EXTRA_DEDUCTION_APPLIES_TO,
  EXTRA_DEDUCTION_BASES,
  EXTRA_DEDUCTION_ROUNDINGS,
  EXTRA_DEDUCTION_RULES,
  HEI_DAILY_TABLES,
  KYOKAI_CARE_RATES,
  KYOKAI_HEALTH_RATES,
  PREFECTURE_CODES,
  WITHHOLDING_TABLES,
  YEAR_END_TABLES,
  RULES_REVIEWED_ON,
  RULES_REVIEW_BY,
  monthIndex,
  setRulesReviewDates,
} from './rates'
import { AUTO_DEDUCTION_NAMES } from './calculate'

// ---------------------------------------------------------------------------
// 形の検査
// ---------------------------------------------------------------------------

const int = z.number().int()
/** 上限なしの行は Infinity（JSON では "Infinity"。revive で数に戻してから検べる） */
const bound = z.union([z.number(), z.literal(Infinity)])
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const year = int.min(2000).max(2100)

const yearMonth = z.object({ year, month: int.min(1).max(12) }).strict()

/** 期間つきの行: from は to より後ろにならず、24 か月を超えない */
function periodRow<T extends z.ZodRawShape>(shape: T) {
  type Span = { from: { year: number; month: number }; to: { year: number; month: number } }
  const spanOf = (row: unknown): number => {
    const { from, to } = row as Span
    return monthIndex(to.year, to.month) - monthIndex(from.year, from.month)
  }
  return z
    .object({ from: yearMonth, to: yearMonth, ...shape })
    .strict()
    .refine((row) => spanOf(row) >= 0, { message: 'from が to より後ろです' })
    .refine((row) => spanOf(row) <= 23, { message: '期間が 24 か月を超えています' })
}

/** [上限, ...] の表: 上限は上へ向かって増え、最後の行だけが上限なし（Infinity） */
function ascendingWithOpenEnd(rows: ReadonlyArray<readonly [number, ...unknown[]]>): boolean {
  if (rows.length === 0) return false
  for (let index = 0; index < rows.length; index += 1) {
    const limit = rows[index]![0]
    const last = index === rows.length - 1
    if (last !== (limit === Infinity)) return false
    if (index > 0 && !(limit > rows[index - 1]![0])) return false
  }
  return true
}

const prefectureRates = z
  .object(Object.fromEntries(PREFECTURE_CODES.map((code) => [code, int.min(3000).max(20000)])))
  .strict()

const businessRates = z
  .object({ general: int.min(0).max(3000), agriculture: int.min(0).max(3000), construction: int.min(0).max(3000) })
  .strict()

const healthRow = periodRow({ rates: prefectureRates })
const careRow = periodRow({ rate: int.min(100).max(5000) })
const childSupportRow = periodRow({ rate: int.min(0).max(3000) })
const employmentRow = z.object({ fiscalYear: year, rates: businessRates }).strict()

const withholdingRow = z
  .object({
    year,
    employmentDeduction: z.array(
      z.tuple([bound, z.union([z.object({ fixed: int }).strict(), z.object({ percent: int, plus: int }).strict()])]),
    ),
    basicDeduction: z.array(z.tuple([bound, int])),
    perDependent: int.min(0),
    brackets: z.array(z.tuple([bound, int, int])),
  })
  .strict()
  .refine((row) => ascendingWithOpenEnd(row.employmentDeduction), { message: '給与所得控除の上限が並んでいません' })
  .refine((row) => ascendingWithOpenEnd(row.basicDeduction), { message: '基礎控除の上限が並んでいません' })
  .refine((row) => ascendingWithOpenEnd(row.brackets), { message: '税額の上限が並んでいません' })

const heiDailyRow = z
  .object({
    year,
    steps: z.array(int.min(0)).length(205),
    over: z.array(z.tuple([int, int, int])).min(1),
  })
  .strict()

const yearEndRow = z
  .object({
    year,
    zeroBelow: int,
    minimumDeduction: int,
    specialRows: z.array(z.tuple([int, int])),
    basic: z.array(z.tuple([bound, int])),
    dependentIncomeMax: int,
    spouseSpecial: z.array(z.tuple([bound, int, int, int])),
    specificRelative: z.array(z.tuple([bound, int])),
    workingStudentMax: int,
    lifeChildSpecial: z.boolean(),
    retireeAdjustMax: int,
  })
  .strict()
  .refine((row) => ascendingWithOpenEnd(row.basic), { message: '基礎控除の上限が並んでいません' })

const bonusRow = z
  .object({
    year,
    rates: z.array(int.min(0)).min(2),
    kou: z.array(z.array(int.min(0))).min(1),
    otsu: z.array(z.tuple([int, int])).min(1),
    otsuBelow: int.min(0),
  })
  .strict()

const commuteRow = z
  .object({
    from: date,
    bands: z.array(z.tuple([bound, int.min(0)])).min(1),
    parkingMax: int.min(0),
  })
  .strict()

/** 追加の法定控除（ADR 0043）。名前は明細の行の名前になるので、自動の行の名前と重ならないものに限る */
const extraDeductionRow = periodRow({
  code: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
  name: z
    .string()
    .min(1)
    .max(20)
    .refine((name) => name === name.trim() && !/[\r\n\t]/.test(name), { message: '名前の前後に空白や改行があります' })
    .refine((name) => !(AUTO_DEDUCTION_NAMES as readonly string[]).includes(name), {
      message: '自動の行の名前と同じです',
    }),
  appliesTo: z.enum(EXTRA_DEDUCTION_APPLIES_TO),
  base: z.enum(EXTRA_DEDUCTION_BASES),
  employeeRate: int.min(0).max(5000),
  employerRate: int.min(0).max(5000),
  rounding: z.enum(EXTRA_DEDUCTION_ROUNDINGS),
  deductibleFromTax: z.boolean(),
}).refine((row) => row.employeeRate > 0, { message: '本人負担率が 0 です' })

/** 表の名前 → 行の検査、同じ行かどうかのキー、足す先の表 */
interface TableSpec {
  schema: z.ZodType<unknown>
  key: (row: never) => string
  target: unknown[]
}

const periodKey = (row: { from: { year: number; month: number } }) => `${row.from.year}-${row.from.month}`

const TABLES = {
  KYOKAI_HEALTH_RATES: { schema: healthRow, key: periodKey, target: KYOKAI_HEALTH_RATES },
  KYOKAI_CARE_RATES: { schema: careRow, key: periodKey, target: KYOKAI_CARE_RATES },
  CHILD_SUPPORT_RATES: { schema: childSupportRow, key: periodKey, target: CHILD_SUPPORT_RATES },
  EMPLOYMENT_RATES: {
    schema: employmentRow,
    key: (row: { fiscalYear: number }) => String(row.fiscalYear),
    target: EMPLOYMENT_RATES,
  },
  EMPLOYMENT_EMPLOYER_RATES: {
    schema: employmentRow,
    key: (row: { fiscalYear: number }) => String(row.fiscalYear),
    target: EMPLOYMENT_EMPLOYER_RATES,
  },
  WITHHOLDING_TABLES: { schema: withholdingRow, key: (row: { year: number }) => String(row.year), target: WITHHOLDING_TABLES },
  HEI_DAILY_TABLES: { schema: heiDailyRow, key: (row: { year: number }) => String(row.year), target: HEI_DAILY_TABLES },
  YEAR_END_TABLES: { schema: yearEndRow, key: (row: { year: number }) => String(row.year), target: YEAR_END_TABLES },
  BONUS_RATE_TABLES: { schema: bonusRow, key: (row: { year: number }) => String(row.year), target: BONUS_RATE_TABLES },
  EXTRA_DEDUCTION_RULES: {
    schema: extraDeductionRow,
    key: (row: { code: string; from: { year: number; month: number } }) => `${row.code}:${row.from.year}-${row.from.month}`,
    target: EXTRA_DEDUCTION_RULES,
  },
  COMMUTE_VEHICLE_TABLES: { schema: commuteRow, key: (row: { from: string }) => row.from, target: COMMUTE_VEHICLE_TABLES },
} as unknown as Record<string, TableSpec>

export const RULES_TABLE_NAMES = Object.keys(TABLES)

const rowsOf = (schema: z.ZodType<unknown>) => z.array(schema)

export const rulesPackSchema = z
  .object({
    schema: z.literal(1),
    /** 公開のたびに変える識別子（画面に出す）。例: 2027-02-25.1 */
    packVersion: z.string().min(1).max(64),
    publishedAt: date,
    /** 公表値を確かめた日・次の確認期限 */
    reviewedOn: date,
    reviewBy: date,
    tables: z
      .object(Object.fromEntries(Object.entries(TABLES).map(([name, spec]) => [name, rowsOf(spec.schema).optional()])))
      .strict(),
  })
  .strict()
  .refine((pack) => pack.reviewedOn <= pack.reviewBy, { message: 'reviewedOn が reviewBy より後ろです' })

export interface RulesPack {
  schema: 1
  packVersion: string
  publishedAt: string
  reviewedOn: string
  reviewBy: string
  tables: Partial<Record<string, unknown[]>>
}

/** JSON の "Infinity" を Infinity に戻す（JSON は Infinity を持てないため） */
export function reviveInfinity(value: unknown): unknown {
  if (value === 'Infinity') return Infinity
  if (Array.isArray(value)) return value.map(reviveInfinity)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, reviveInfinity(v)]))
  }
  return value
}

/** rates.ts の表を JSON にできる形へ（Infinity → "Infinity"）。公開用のファイルを作る・検査するときに使う */
export function hideInfinity(value: unknown): unknown {
  if (value === Infinity) return 'Infinity'
  if (Array.isArray(value)) return value.map(hideInfinity)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, hideInfinity(v)]))
  }
  return value
}

/** 追加の法定控除: 同じ識別子は同じ名前・名前は識別子ごとに 1 つ（いま入っている行とも照らす） */
function extraDeductionNamesConsistent(pack: RulesPack): string | null {
  const rows = (pack.tables['EXTRA_DEDUCTION_RULES'] ?? []) as Array<{ code: string; name: string }>
  if (rows.length === 0) return null
  const nameOf = new Map<string, string>()
  const codeOf = new Map<string, string>()
  for (const row of [...EXTRA_DEDUCTION_RULES, ...rows]) {
    const knownName = nameOf.get(row.code)
    if (knownName !== undefined && knownName !== row.name) {
      return `追加の控除「${row.code}」の名前が食い違っています（${knownName}／${row.name}）`
    }
    nameOf.set(row.code, row.name)
    const knownCode = codeOf.get(row.name)
    if (knownCode !== undefined && knownCode !== row.code) {
      return `追加の控除の名前「${row.name}」が、別の識別子（${knownCode}／${row.code}）で使われています`
    }
    codeOf.set(row.name, row.code)
  }
  return null
}

export type ParseRulesPackResult = { ok: true; pack: RulesPack } | { ok: false; message: string }

/** 公開されたファイルの中身（JSON を読んだ値）を検べる。1 か所でも外れたら使わない。 */
export function parseRulesPack(raw: unknown): ParseRulesPackResult {
  const parsed = rulesPackSchema.safeParse(reviveInfinity(raw))
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const where = first ? first.path.join('.') : ''
    return { ok: false, message: `法令値ファイルの形が正しくありません（${where || '全体'}: ${first?.message ?? ''}）` }
  }
  const pack = parsed.data as RulesPack
  const inconsistent = extraDeductionNamesConsistent(pack)
  if (inconsistent !== null) return { ok: false, message: `法令値ファイルの形が正しくありません（${inconsistent}）` }
  return { ok: true, pack }
}

// ---------------------------------------------------------------------------
// rates.ts の表への追加
// ---------------------------------------------------------------------------

interface Snapshot {
  tables: Map<string, unknown[]>
  reviewedOn: string
  reviewBy: string
}

let original: Snapshot | null = null
let appliedVersion: string | null = null

function takeSnapshot(): Snapshot {
  return {
    tables: new Map(Object.entries(TABLES).map(([name, spec]) => [name, [...spec.target]])),
    reviewedOn: RULES_REVIEWED_ON,
    reviewBy: RULES_REVIEW_BY,
  }
}

/** 検べ済みの法令値ファイルを表に足す。何度流しても同じ結果になる（同じ行は置き換えるだけ）。 */
export function applyRulesPack(pack: RulesPack): { added: number; replaced: number } {
  original ??= takeSnapshot()
  let added = 0
  let replaced = 0
  for (const [name, rows] of Object.entries(pack.tables)) {
    const spec = TABLES[name]
    if (!spec || !rows) continue
    for (const row of rows) {
      const key = spec.key(row as never)
      const index = spec.target.findIndex((existing) => spec.key(existing as never) === key)
      if (index >= 0) {
        spec.target[index] = row
        replaced += 1
      } else {
        spec.target.push(row)
        added += 1
      }
    }
  }
  // 期限は進める向きにだけ変える
  if (pack.reviewBy > RULES_REVIEW_BY) setRulesReviewDates(pack.reviewedOn, pack.reviewBy)
  appliedVersion = pack.packVersion
  return { added, replaced }
}

/** 取り込んだ法令値ファイルの版（まだ取り込んでいなければ null） */
export function appliedRulesPackVersion(): string | null {
  return appliedVersion
}

/** テスト用: 取り込む前の状態に戻す */
export function resetRulesPackForTests(): void {
  if (!original) return
  for (const [name, spec] of Object.entries(TABLES)) {
    spec.target.splice(0, spec.target.length, ...(original.tables.get(name) ?? []))
  }
  setRulesReviewDates(original.reviewedOn, original.reviewBy)
  original = null
  appliedVersion = null
}
