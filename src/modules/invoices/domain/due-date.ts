/**
 * 支払期日の自動計算。
 *
 * 【タイムゾーンの扱い】
 *   支払期日は「暦の上の日付」であり時刻を持たない。Date オブジェクトで計算すると
 *   UTC 換算で 1 日ずれる事故が起きるため、このモジュールは {year, month, day} の
 *   プレーンな日付だけを扱い、Date を一切使わない。
 *
 * 【会社固有情報を持たない】
 *   支払サイトの定義は payment_terms.rule（JSONB）から渡される。
 *   このファイルに取引先名や会社名の分岐を書いてはならない。
 */

export interface PlainDate {
  /** 西暦 */
  year: number
  /** 1-12 */
  month: number
  /** 1-31 */
  day: number
}

/**
 * 支払サイトのルール。payment_terms.rule に JSONB で保存する。
 *
 *   month_end     : offset_months か月後の月末
 *   day_of_month  : offset_months か月後の day 日（存在しない日は月末に丸める）
 *   days_after    : 請求日から days 日後
 */
export type PaymentTermRule =
  | { type: 'month_end'; offset_months: number }
  | { type: 'day_of_month'; offset_months: number; day: number }
  | { type: 'days_after'; days: number }

/** ルールが未設定・不正な場合のフォールバック（要件 6-4「上記以外・未設定 → 翌月末」）。 */
export const FALLBACK_RULE: PaymentTermRule = { type: 'month_end', offset_months: 1 }

/** 標準で用意する支払サイト。seed 時に payment_terms へ投入する。 */
export const STANDARD_PAYMENT_TERMS: ReadonlyArray<{
  code: string
  label: string
  rule: PaymentTermRule
}> = [
  { code: 'month_end_next_month', label: '月末締翌月末', rule: { type: 'month_end', offset_months: 1 } },
  { code: 'month_end_2months', label: '月末締翌々月末', rule: { type: 'month_end', offset_months: 2 } },
  { code: 'next_month_10', label: '翌月10日', rule: { type: 'day_of_month', offset_months: 1, day: 10 } },
  { code: 'next_month_20', label: '翌月20日', rule: { type: 'day_of_month', offset_months: 1, day: 20 } },
  { code: 'days_after_30', label: '30日後', rule: { type: 'days_after', days: 30 } },
]

/** うるう年を考慮した、その月の日数。 */
export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/** 月を加算する。日は保持せず、呼び出し側で決める。 */
function addMonths(year: number, month: number, offset: number): { year: number; month: number } {
  const zeroBased = (year * 12 + (month - 1)) + offset
  return { year: Math.floor(zeroBased / 12), month: (zeroBased % 12) + 1 }
}

/** 日数を加算する（暦日ベース）。 */
function addDays(date: PlainDate, days: number): PlainDate {
  let { year, month, day } = date
  let remaining = days

  while (remaining > 0) {
    const inMonth = daysInMonth(year, month)
    const stepsToMonthEnd = inMonth - day
    if (remaining <= stepsToMonthEnd) {
      day += remaining
      remaining = 0
    } else {
      remaining -= stepsToMonthEnd + 1
      day = 1
      const next = addMonths(year, month, 1)
      year = next.year
      month = next.month
    }
  }

  return { year, month, day }
}

/**
 * 請求日と支払サイトから支払期日を計算する。
 *
 * @param issueDate 請求日（JST の暦日）
 * @param rule 支払サイト。null/undefined の場合はフォールバック（翌月末）
 */
export function calcDueDate(issueDate: PlainDate, rule?: PaymentTermRule | null): PlainDate {
  const effective = rule ?? FALLBACK_RULE

  switch (effective.type) {
    case 'month_end': {
      const { year, month } = addMonths(issueDate.year, issueDate.month, effective.offset_months)
      return { year, month, day: daysInMonth(year, month) }
    }

    case 'day_of_month': {
      const { year, month } = addMonths(issueDate.year, issueDate.month, effective.offset_months)
      const last = daysInMonth(year, month)
      // 存在しない日（2 月 31 日など）は月末に丸める
      return { year, month, day: Math.min(effective.day, last) }
    }

    case 'days_after':
      return addDays(issueDate, effective.days)

    default:
      // 未知のルールはフォールバックへ（DB に将来の値が入っていても落ちないように）
      return calcDueDate(issueDate, FALLBACK_RULE)
  }
}

/** 'YYYY-MM-DD' に整形する。DB 保存・表示の両方で使う。 */
export function formatPlainDate(date: PlainDate): string {
  const mm = String(date.month).padStart(2, '0')
  const dd = String(date.day).padStart(2, '0')
  return `${date.year}-${mm}-${dd}`
}

/** 'YYYY-MM-DD' を PlainDate へ。形式が違う場合は null。 */
export function parsePlainDate(value: string): PlainDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])

  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null

  return { year, month, day }
}
