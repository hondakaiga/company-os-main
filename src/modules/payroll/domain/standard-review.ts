/**
 * 標準報酬月額の見直し（定時決定・随時改定）の候補を出す（純粋関数）。2026-10-26 段階 1。
 *
 * 結果は「候補」で、画面に根拠を並べて管理者に確かめてもらう。登録は管理者が押したときだけ。
 * 届出（算定基礎届・月額変更届）は会社が年金事務所等に出すもので、ここでは作らない。
 *
 * 【報酬に入れるもの】
 *   給与明細書（賞与を除く）の支給の行。通勤手当は報酬に入る。
 *   立替経費の精算（名前に「立替」「精算」を含む行）は報酬ではないので入れない。
 *   支払った月で数える（明細の対象月ではなく、支払日の月）。
 *
 * 【支払基礎日数】
 *   明細の勤怠の「出勤日数」＋「有給休暇」で数える。勤怠を入れていない月は「不明」とし、数に入れる
 *   （月給で欠勤控除をしていなければ、支払基礎日数は暦日数で、17 日を下回らないため）。
 *   入れてあって 17 日未満の月は除く。短時間労働者（特定適用事業所等の 4 分の 3 未満の方）は 11 日以上が
 *   基準なので、この人には当てはまらない。画面で注意を出す。
 *
 * 【定時決定】（健康保険法 41 条・厚生年金保険法 21 条）
 *   7 月 1 日に被保険者である人の、4〜6 月に払った報酬のうち、支払基礎日数 17 日以上の月の平均
 *   （1 円未満切り捨て）で標準報酬月額を決め、その年の 9 月から翌年 8 月まで使う。
 *   6 月 1 日以降に資格を取った人、7〜9 月に随時改定がある人は対象外。
 *   17 日以上の月が 1 つも無ければ、それまでの標準報酬月額のまま。
 *
 * 【随時改定】（健康保険法 43 条・厚生年金保険法 23 条）
 *   固定的賃金（基本給・各種手当など、時間外・深夜・休日の手当や歩合を除くもの）が変わった月から
 *   3 か月続けて支払基礎日数が 17 日以上あり、その 3 か月の報酬の平均（固定でない分も含む）が
 *   それまでの標準報酬月額と 2 等級以上違うとき、4 か月目から改定する。
 *   固定的賃金が上がったのに平均が下がった（またはその逆）ときは改定しない。
 *
 * 【扱わないもの（画面で注意を出す）】
 *   - 固定的賃金が変わったかどうかは、明細の行の名前から推し量る（上の除外する名前以外の支給の合計）
 *   - 上限・下限の等級での 1 等級差の特例、年間平均による保険者算定、昇給の遡及分の差し引き
 *   - 厚生年金の等級は健康保険の額から出す（88,000〜650,000 に収める）ため、別に判定しない
 */

import type { ItemCategory } from '@/modules/payslips/domain/item-category'
import { standardFor, type StandardHistoryEntry, type YearMonth } from './eligibility'
import { HEALTH_GRADES, monthIndex } from './rates'

/** 支払基礎日数の基準（一般の被保険者） */
export const BASE_DAYS_MIN = 17

/** 報酬に入れない支給（立替経費の精算・年末調整の還付） */
const NOT_REMUNERATION = /立替|精算|年末調整/
/** 固定的賃金に入れない支給（固定でない手当・歩合など） */
const NOT_FIXED = /時間外|残業|深夜|休日|歩合|インセンティブ|賞与|立替|精算|年末調整/

/** 1 枚の給与明細書（賞与を除く）の、見直しに使う部分 */
export interface RemunerationSlip {
  /** 'YYYY-MM-DD' */
  payDate: string
  /** category（041）があればそれで、無ければ名前で「報酬に入れない行」を見分ける */
  earnings: ReadonlyArray<{ name: string; amount: number; category?: ItemCategory }>
  /** 出勤日数（勤怠に入れていなければ undefined） */
  workDays?: number | undefined
  /** 有給休暇の日数 */
  paidLeaveDays?: number | undefined
}

/** 支払った月ごとにまとめたもの */
export interface PayMonth {
  year: number
  month: number
  /** 報酬（立替を除く支給の合計） */
  remuneration: number
  /** 固定的賃金と推し量った額 */
  fixed: number
  /** 支払基礎日数（勤怠が無ければ null） */
  baseDays: number | null
  /** 平均に入れるか（支払基礎日数が 17 日以上、または不明） */
  counted: boolean
}

function payMonthOf(payDate: string): YearMonth | null {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(payDate)
  if (match === null) return null
  return { year: Number(match[1]), month: Number(match[2]) }
}

function fromIndex(index: number): YearMonth {
  return { year: Math.floor(index / 12), month: (index % 12) + 1 }
}

/** 明細を支払月ごとにまとめる（同じ月に 2 枚あれば足す） */
export function groupByPayMonth(slips: readonly RemunerationSlip[]): Map<number, PayMonth> {
  const months = new Map<number, PayMonth>()
  for (const slip of slips) {
    const pay = payMonthOf(slip.payDate)
    if (pay === null) continue
    const key = monthIndex(pay.year, pay.month)
    let remuneration = 0
    let fixed = 0
    for (const item of slip.earnings) {
      if (!Number.isSafeInteger(item.amount) || item.amount < 0) continue
      // 立替経費の精算・年末調整の還付は報酬ではない（種類で。無ければ名前で）
      const excluded =
        item.category !== undefined ? item.category === 'reimburse' || item.category === 'year_end' : NOT_REMUNERATION.test(item.name)
      if (excluded) continue
      remuneration += item.amount
      if (!NOT_FIXED.test(item.name)) fixed += item.amount
    }
    const days = slip.workDays === undefined ? null : slip.workDays + (slip.paidLeaveDays ?? 0)
    const current = months.get(key)
    if (current === undefined) {
      months.set(key, { ...pay, remuneration, fixed, baseDays: days, counted: true })
    } else {
      current.remuneration += remuneration
      current.fixed += fixed
      current.baseDays = days === null ? current.baseDays : (current.baseDays ?? 0) + days
    }
  }
  for (const value of months.values()) {
    value.counted = value.baseDays === null || value.baseDays >= BASE_DAYS_MIN
  }
  return months
}

/** 健康保険の等級（1〜50）。標準報酬月額の額でなければ null */
export function healthGradeOf(amount: number): number | null {
  const index = HEALTH_GRADES.findIndex(([value]) => value === amount)
  return index < 0 ? null : index + 1
}

function gradeAmountOf(remuneration: number): number {
  let value = HEALTH_GRADES[0]![0]
  for (const [grade, lower] of HEALTH_GRADES) {
    if (remuneration >= lower) value = grade
  }
  return value
}

/** その保険料の月に効いている標準報酬月額（履歴 → 登録した 1 つの値の順。計算と同じ） */
function standardAt(
  premium: YearMonth,
  history: readonly StandardHistoryEntry[],
  fallback: number | null,
): number | null {
  return standardFor(premium, history)?.amount ?? fallback
}

function registeredAt(from: YearMonth, history: readonly StandardHistoryEntry[]): StandardHistoryEntry | null {
  return history.find((entry) => entry.from.year === from.year && entry.from.month === from.month) ?? null
}

// ---------------------------------------------------------------------------
// 随時改定
// ---------------------------------------------------------------------------

export interface ChangeCandidate {
  /** 固定的賃金が変わった支払月 */
  changedIn: YearMonth
  direction: 'up' | 'down'
  previousFixed: number
  fixed: number
  /** 変わった月から 3 か月 */
  months: PayMonth[]
  average: number
  /** それまでの標準報酬月額 */
  previous: number
  /** 平均から出した標準報酬月額 */
  next: number
  /** 等級の差（上がれば正） */
  gradeDiff: number
  /** この月の保険料から（4 か月目） */
  from: YearMonth
  /** 同じ月から始まる履歴が既にある */
  registered: StandardHistoryEntry | null
}

/** 固定的賃金が変わったのに随時改定にならなかった月と、その理由（画面で確かめてもらう） */
export interface ChangeSkipped {
  changedIn: YearMonth
  reason: string
}

export interface ReviewInput {
  slips: readonly RemunerationSlip[]
  history: readonly StandardHistoryEntry[]
  /** 履歴が無いときの、登録した標準報酬月額 */
  standardMonthly: number | null
  /** 社会保険の資格取得日・喪失日 'YYYY-MM-DD' */
  socialAcquiredOn: string | null
  socialLostOn: string | null
  /** 今日（日本時間）の年月 */
  today: YearMonth
}

export function findChangeCandidates(input: ReviewInput): { candidates: ChangeCandidate[]; skipped: ChangeSkipped[] } {
  const months = groupByPayMonth(input.slips)
  const keys = [...months.keys()].sort((a, b) => a - b)
  const candidates: ChangeCandidate[] = []
  const skipped: ChangeSkipped[] = []

  for (const key of keys) {
    const before = months.get(key - 1)
    const current = months.get(key)!
    if (before === undefined || before.fixed === current.fixed) continue
    const changedIn = { year: current.year, month: current.month }
    const window = [current, months.get(key + 1), months.get(key + 2)]
    if (window.some((item) => item === undefined)) {
      // まだ 3 か月たっていない（または途中の月に給与が無い）
      const waiting = key + 2 >= monthIndex(input.today.year, input.today.month)
      skipped.push({
        changedIn,
        reason: waiting
          ? '変わった月から 3 か月分の給与がまだそろっていません。そろったら判定します。'
          : '変わった月から 3 か月続けて給与を払っていないため、随時改定の対象になりません。',
      })
      continue
    }
    const three = window as PayMonth[]
    if (three.some((item) => !item.counted)) {
      skipped.push({ changedIn, reason: '3 か月のうち、支払基礎日数が 17 日未満の月があるため、随時改定の対象になりません。' })
      continue
    }
    const from = fromIndex(key + 3)
    const previous = standardAt(fromIndex(key + 2), input.history, input.standardMonthly)
    if (previous === null) {
      skipped.push({ changedIn, reason: 'それまでの標準報酬月額が登録されていないため、比べられません。' })
      continue
    }
    const average = Math.floor(three.reduce((sum, item) => sum + item.remuneration, 0) / 3)
    const next = gradeAmountOf(average)
    const previousGrade = healthGradeOf(previous)
    const nextGrade = healthGradeOf(next)
    if (previousGrade === null || nextGrade === null) continue
    const gradeDiff = nextGrade - previousGrade
    const direction = current.fixed > before.fixed ? 'up' : 'down'
    if (Math.abs(gradeDiff) < 2) {
      skipped.push({ changedIn, reason: `3 か月の平均（${yen(average)} 円）とそれまでの額の差が 2 等級未満のため、改定しません。` })
      continue
    }
    if ((direction === 'up' && gradeDiff < 0) || (direction === 'down' && gradeDiff > 0)) {
      skipped.push({
        changedIn,
        reason: `固定的賃金は${direction === 'up' ? '上がった' : '下がった'}のに、平均は${gradeDiff > 0 ? '上がった' : '下がった'}ため、改定しません。`,
      })
      continue
    }
    candidates.push({
      changedIn,
      direction,
      previousFixed: before.fixed,
      fixed: current.fixed,
      months: three,
      average,
      previous,
      next,
      gradeDiff,
      from,
      registered: registeredAt(from, input.history),
    })
  }
  return { candidates, skipped }
}

// ---------------------------------------------------------------------------
// 定時決定
// ---------------------------------------------------------------------------

export type RegularReview =
  | {
      kind: 'decided'
      year: number
      /** 4〜6 月（給与が無い月は入らない） */
      months: PayMonth[]
      average: number
      next: number
      /** それまでの標準報酬月額（無ければ null） */
      previous: number | null
      from: YearMonth
      registered: StandardHistoryEntry | null
    }
  | { kind: 'keep'; year: number; months: PayMonth[]; previous: number | null; message: string }
  | { kind: 'excluded'; year: number; message: string }

/** いま見せる定時決定の年（7 月を過ぎていればその年、まだなら前の年） */
export function regularYearOf(today: YearMonth): number {
  return today.month >= 7 ? today.year : today.year - 1
}

export function reviewRegular(input: ReviewInput, changeCandidates: readonly ChangeCandidate[]): RegularReview {
  const year = regularYearOf(input.today)
  const july1 = `${year}-07-01`
  const june1 = `${year}-06-01`

  if (input.socialAcquiredOn !== null && input.socialAcquiredOn >= june1) {
    return { kind: 'excluded', year, message: `${year}年6月1日以降に資格を取ったため、${year}年の定時決定の対象ではありません（資格取得時の額を翌年8月まで使います）。` }
  }
  if (input.socialLostOn !== null && input.socialLostOn <= july1) {
    return { kind: 'excluded', year, message: `${year}年7月1日より前に資格を失っているため、対象ではありません。` }
  }
  const inJulyToSeptember = (from: YearMonth): boolean => from.year === year && from.month >= 7 && from.month <= 9
  const change =
    input.history.find((entry) => entry.reason === 'change' && inJulyToSeptember(entry.from)) ??
    changeCandidates.find((candidate) => inJulyToSeptember(candidate.from))
  if (change !== undefined) {
    return {
      kind: 'excluded',
      year,
      message: `${year}年${change.from.month}月から随時改定があるため、${year}年の定時決定の対象ではありません。`,
    }
  }

  const months = groupByPayMonth(input.slips)
  const target = [4, 5, 6]
    .map((month) => months.get(monthIndex(year, month)))
    .filter((item): item is PayMonth => item !== undefined)
  const previous = standardAt({ year, month: 8 }, input.history, input.standardMonthly)
  const counted = target.filter((item) => item.counted)
  if (counted.length === 0) {
    return {
      kind: 'keep',
      year,
      months: target,
      previous,
      message:
        target.length === 0
          ? `${year}年4〜6月に払った給与明細がありません。この期間に給与が無ければ、それまでの標準報酬月額のままです。`
          : `4〜6月に支払基礎日数 17 日以上の月が無いため、それまでの標準報酬月額のままです。`,
    }
  }
  const average = Math.floor(counted.reduce((sum, item) => sum + item.remuneration, 0) / counted.length)
  const from = { year, month: 9 }
  return {
    kind: 'decided',
    year,
    months: target,
    average,
    next: gradeAmountOf(average),
    previous,
    from,
    registered: registeredAt(from, input.history),
  }
}

/** 定時決定と随時改定の候補をまとめて出す */
export function reviewStandard(input: ReviewInput): {
  regular: RegularReview
  changes: ChangeCandidate[]
  skipped: ChangeSkipped[]
} {
  const { candidates, skipped } = findChangeCandidates(input)
  return { regular: reviewRegular(input, candidates), changes: candidates, skipped }
}

const YEN = new Intl.NumberFormat('ja-JP')
function yen(value: number): string {
  return YEN.format(value)
}
