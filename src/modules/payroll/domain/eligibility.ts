/**
 * 社会保険料がその月にかかるか、どの標準報酬月額を使うか、住民税をいくら引くか（純粋関数）。2026-10-25 段階 1。
 *
 * 【資格の取得・喪失】（健康保険法・厚生年金保険法）
 *   - 保険料は「資格を取った日の月」から「資格を失った日の月の前月」までかかる
 *   - 資格を失う日は、退職日の翌日（月末に辞めると翌月 1 日が喪失日で、その月の分までかかる）
 *   - 同じ月に取って失った（同月得喪）ときは、その月の分がかかる
 *
 * 【産前産後休業・育児休業の免除】
 *   - 休業を始めた日の月から、終わった日の翌日の月の前月までは、健康保険・介護保険・子ども・子育て支援金・
 *     厚生年金の保険料がかからない（本人・会社とも）
 *   - 育児休業は、同じ月の中で始まって終わり、その月に 14 日以上休んだときも、その月はかからない
 *     （2022 年 10 月からの決まり）
 *   - 雇用保険料は、実際に払った賃金にかかるので免除の対象ではない
 *
 * 【標準報酬月額の履歴】
 *   資格取得時決定・定時決定（9 月から）・随時改定で変わる。保険料の対象月に効いている値を使う。
 *
 * 【住民税】
 *   特別徴収税額の決定通知書の 6 月〜翌 5 月の 12 か月分。年度は 6 月始まり。
 */

import { monthIndex } from './rates'

export interface YearMonth {
  year: number
  month: number
}

function parse(value: string | null): { year: number; month: number; day: number } | null {
  if (value === null) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** 'YYYY-MM-DD' の翌日の年月 */
function nextDayMonth(value: string): YearMonth | null {
  const parsed = parse(value)
  if (parsed === null) return null
  const date = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + 1))
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }
}

// ---------------------------------------------------------------------------
// 資格の取得・喪失
// ---------------------------------------------------------------------------

export type MembershipResult =
  | { covered: true; note: string | null }
  | { covered: false; reason: string }

/**
 * 保険料の対象月に、社会保険の資格があるか。
 * @param acquiredOn 資格取得日（入社日など）
 * @param lostOn     資格喪失日（退職日の翌日）
 */
export function socialMembership(
  premium: YearMonth,
  acquiredOn: string | null,
  lostOn: string | null,
): MembershipResult {
  const target = monthIndex(premium.year, premium.month)
  const acquired = parse(acquiredOn)
  const lost = parse(lostOn)
  const acquiredIndex = acquired === null ? null : monthIndex(acquired.year, acquired.month)
  const lostIndex = lost === null ? null : monthIndex(lost.year, lost.month)

  if (acquiredIndex !== null && target < acquiredIndex) {
    return { covered: false, reason: `資格取得（${acquiredOn}）より前の月のため、社会保険料はかかりません` }
  }
  if (lostIndex !== null && target >= lostIndex) {
    // 同月得喪: 取得と喪失が同じ月なら、その月の分はかかる
    if (acquiredIndex !== null && acquiredIndex === lostIndex && target === lostIndex) {
      return {
        covered: true,
        note: '同じ月に資格を取って失った（同月得喪）ため、その月の保険料がかかります（厚生年金は、その月にほかの年金に入ると還付されることがあります）',
      }
    }
    return { covered: false, reason: `資格喪失（${lostOn}）の月以後のため、社会保険料はかかりません` }
  }
  return { covered: true, note: null }
}

// ---------------------------------------------------------------------------
// 産前産後休業・育児休業
// ---------------------------------------------------------------------------

export const LEAVE_KINDS = ['maternity', 'childcare'] as const
export type LeaveKind = (typeof LEAVE_KINDS)[number]

export const LEAVE_KIND_LABELS: Record<LeaveKind, string> = {
  maternity: '産前産後休業',
  childcare: '育児休業',
}

export interface LeavePeriod {
  kind: LeaveKind
  /** 休業を始めた日 */
  startsOn: string
  /** 休業を終えた日（まだ休んでいるなら null） */
  endsOn: string | null
}

/** その月の社会保険料が、休業で免除になるか。なるなら、どの休業か */
export function leaveExemption(premium: YearMonth, leaves: readonly LeavePeriod[]): LeavePeriod | null {
  const target = monthIndex(premium.year, premium.month)
  for (const leave of leaves) {
    const start = parse(leave.startsOn)
    if (start === null) continue
    const startIndex = monthIndex(start.year, start.month)
    if (target < startIndex) continue

    if (leave.endsOn === null) return leave
    const end = parse(leave.endsOn)
    const after = nextDayMonth(leave.endsOn)
    if (end === null || after === null) continue
    // 始めた月から、終わった日の翌日の月の前月まで
    if (target < monthIndex(after.year, after.month)) return leave

    // 育児休業: 同じ月の中で始まって終わり、14 日以上休んだ月
    if (
      leave.kind === 'childcare' &&
      startIndex === target &&
      monthIndex(end.year, end.month) === target &&
      end.day - start.day + 1 >= 14 &&
      end.day <= daysInMonth(end.year, end.month)
    ) {
      return leave
    }
  }
  return null
}

/**
 * 賞与の社会保険料が、休業で免除になるか（賞与を払った月で判定）。
 *
 *   - 産前産後休業: 月の給与と同じ（始めた月から、終わった日の翌日の月の前月まで）
 *   - 育児休業: 同じ月の範囲で、かつ休業が連続して 1 か月を超えるときだけ（2022 年 10 月からの決まり）。
 *     月の給与にある「同じ月に 14 日以上」の決まりは、賞与には無い
 *   - 育児休業の終了日が未定なら免除として扱い、uncertain を立てる（1 か月以内で終わったら直してもらう）
 */
export function bonusLeaveExemption(
  pay: YearMonth,
  leaves: readonly LeavePeriod[],
): { leave: LeavePeriod; uncertain: boolean } | null {
  const target = monthIndex(pay.year, pay.month)
  for (const leave of leaves) {
    const start = parse(leave.startsOn)
    if (start === null) continue
    if (target < monthIndex(start.year, start.month)) continue

    if (leave.endsOn === null) return { leave, uncertain: leave.kind === 'childcare' }
    const after = nextDayMonth(leave.endsOn)
    if (after === null || target >= monthIndex(after.year, after.month)) continue
    if (leave.kind === 'maternity') return { leave, uncertain: false }
    if (longerThanOneMonth(leave.startsOn, leave.endsOn)) return { leave, uncertain: false }
  }
  return null
}

/**
 * 開始日から終了日まで（両端を含む）が 1 か月を超えるか。
 * 1 か月は、開始日の翌月の同じ日の前日まで（3/15 開始なら 4/14 まで）。それより後に終われば超える。
 * 翌月に同じ日が無いとき（1/31 開始など）は、翌月の末日までを 1 か月とする。
 */
export function longerThanOneMonth(startsOn: string, endsOn: string): boolean {
  const start = parse(startsOn)
  const end = parse(endsOn)
  if (start === null || end === null) return false
  const nextYear = start.month === 12 ? start.year + 1 : start.year
  const nextMonth = start.month === 12 ? 1 : start.month + 1
  // 1 か月の最後の日
  const lastDay =
    start.day === 1
      ? { year: start.year, month: start.month, day: daysInMonth(start.year, start.month) }
      : start.day - 1 > daysInMonth(nextYear, nextMonth)
        ? { year: nextYear, month: nextMonth, day: daysInMonth(nextYear, nextMonth) }
        : { year: nextYear, month: nextMonth, day: start.day - 1 }
  const key = (value: { year: number; month: number; day: number }): number =>
    value.year * 10000 + value.month * 100 + value.day
  return key(end) > key(lastDay)
}

// ---------------------------------------------------------------------------
// 標準報酬月額の履歴
// ---------------------------------------------------------------------------

export const STANDARD_REASONS = ['acquisition', 'regular', 'change', 'other'] as const
export type StandardReason = (typeof STANDARD_REASONS)[number]

export const STANDARD_REASON_LABELS: Record<StandardReason, string> = {
  acquisition: '資格取得時決定',
  regular: '定時決定（9 月から）',
  change: '随時改定',
  other: 'そのほか',
}

export interface StandardHistoryEntry {
  /** この月の保険料から使う */
  from: YearMonth
  amount: number
  reason: StandardReason
}

/** 保険料の対象月に効いている標準報酬月額（履歴が無い・まだ始まっていないなら null） */
export function standardFor(premium: YearMonth, history: readonly StandardHistoryEntry[]): StandardHistoryEntry | null {
  const target = monthIndex(premium.year, premium.month)
  let picked: StandardHistoryEntry | null = null
  for (const entry of history) {
    const index = monthIndex(entry.from.year, entry.from.month)
    if (index <= target && (picked === null || index > monthIndex(picked.from.year, picked.from.month))) {
      picked = entry
    }
  }
  return picked
}

// ---------------------------------------------------------------------------
// 住民税（6 月〜翌 5 月）
// ---------------------------------------------------------------------------

/** 年度ごとの 12 か月分（[6 月, 7 月, …, 翌 5 月]）。キーは年度（6 月の年） */
export type ResidentTaxTable = Readonly<Record<string, readonly number[]>>

/** 支払月が属する住民税の年度と、その中の何番目の月か */
export function residentTaxSlot(pay: YearMonth): { fiscalYear: number; index: number } {
  return {
    fiscalYear: pay.month >= 6 ? pay.year : pay.year - 1,
    index: (pay.month - 6 + 12) % 12,
  }
}

/** 6 月分と 7 月〜翌 5 月分から、12 か月分の並びを作る（決定通知書の多くはこの形） */
export function residentTaxMonths(june: number, monthly: number): number[] {
  return [june, ...Array.from({ length: 11 }, () => monthly)]
}

/** 住民税の月の表を作る見出し（6 月〜翌 5 月） */
export const RESIDENT_TAX_MONTH_LABELS = ['6月', '7月', '8月', '9月', '10月', '11月', '12月', '1月', '2月', '3月', '4月', '5月'] as const
