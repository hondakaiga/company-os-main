/**
 * 出勤予定の月間カレンダー（純粋関数）。
 *
 * 【何のためにあるか】
 *   全員が固定曜日ではない会社では、提出対象を曜日で決められない。
 *   1 か月ぶんの出勤日を一度に選んで保存する画面のために、
 *   「月 → 月曜はじまりの格子」と「選びやすくする改ら」をここで作る。
 *
 * 【保存のしかたは「置き換え」】
 *   画面で選んだ日の集まりが、そのままその月の予定になる。
 *   足すだけにすると、押し間違えた日を消す手段が別に要る。
 *
 * 【今日より前も選べる】
 *   予定は前もって入れるものだが、入れ忘れた月を後から埋める場面もある。
 *   過去の日を選べなくすると、その月の提出状況は二度と正しくならない。
 *   過去かどうかは画面で薄く示すだけにして、操作は止めない。
 */

import { daysInMonth } from './calendar'
import { WEEKDAYS, type Weekday } from './submission'

export interface ScheduleCell {
  /** 'YYYY-MM-DD' */
  date: string
  /** 1〜31 */
  day: number
  weekday: Weekday
  /** 出勤予定として選ばれているか。 */
  selected: boolean
  /** 今日より前か。 */
  isPast: boolean
  isToday: boolean
}

export interface ScheduleMonth {
  /** 月曜はじまりの週の並び。月の外は null。 */
  weeks: Array<Array<ScheduleCell | null>>
  /** 選ばれている日の数。 */
  selectedCount: number
  /** その月の日数。 */
  dayCount: number
}

export interface ScheduleInput {
  year: number
  month: number
  /** JST の今日（'YYYY-MM-DD'）。 */
  today: string
  /** 出勤予定として選ばれている日。 */
  selected: ReadonlySet<string>
}

function formatDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** 月曜を 0 とした曜日の位置。 */
function weekdayIndex(date: string): number {
  const parsed = new Date(`${date}T00:00:00Z`)
  return (parsed.getUTCDay() + 6) % 7
}

/** その月のすべての日（'YYYY-MM-DD'）。 */
export function datesInMonth(year: number, month: number): string[] {
  const total = daysInMonth(year, month)
  const dates: string[] = []
  for (let day = 1; day <= total; day += 1) dates.push(formatDate(year, month, day))
  return dates
}

/**
 * その月のうち、指定した曜日にあたる日。
 *
 * 「月〜金を全部選ぶ」のような改らに使う。曜日の並びは呼び出し側が決める。
 */
export function datesOfWeekdays(
  year: number,
  month: number,
  weekdays: readonly Weekday[],
): string[] {
  const wanted = new Set(weekdays)
  return datesInMonth(year, month).filter((date) => {
    const weekday = WEEKDAYS[weekdayIndex(date)]
    return weekday !== undefined && wanted.has(weekday)
  })
}

/**
 * 前の月の予定を、この月の「同じ日付」に移す。
 *
 * 【なぜ曜日ではなく日付でそろえるか】
 *   数日続けて出て 1〜2 日休む並びは、曜日に紐づいていない。
 *   曜日でそろえると、31 日の月と 30 日の月で 1 日ずつずれていく。
 *   日付でそろえたうえで、足りない日（31 日が無い月など）は落とす。
 *   あくまで下書きであり、保存する前に画面で直せる。
 */
export function copyDaysToMonth(
  previous: readonly string[],
  year: number,
  month: number,
): string[] {
  const total = daysInMonth(year, month)
  const days = new Set<number>()

  for (const date of previous) {
    const day = Number(date.slice(8, 10))
    if (Number.isInteger(day) && day >= 1 && day <= total) days.add(day)
  }

  return [...days].sort((a, b) => a - b).map((day) => formatDate(year, month, day))
}

export function buildScheduleMonth(input: ScheduleInput): ScheduleMonth {
  const total = daysInMonth(input.year, input.month)
  const cells: ScheduleCell[] = []

  for (let day = 1; day <= total; day += 1) {
    const date = formatDate(input.year, input.month, day)
    const weekday = WEEKDAYS[weekdayIndex(date)] ?? 'mon'

    cells.push({
      date,
      day,
      weekday,
      selected: input.selected.has(date),
      isPast: date < input.today,
      isToday: date === input.today,
    })
  }

  const weeks: Array<Array<ScheduleCell | null>> = []
  let week: Array<ScheduleCell | null> = Array.from(
    { length: weekdayIndex(formatDate(input.year, input.month, 1)) },
    () => null,
  )

  for (const cell of cells) {
    week.push(cell)
    if (week.length === 7) {
      weeks.push(week)
      week = []
    }
  }

  if (week.length > 0) {
    while (week.length < 7) week.push(null)
    weeks.push(week)
  }

  return {
    weeks,
    selectedCount: cells.filter((cell) => cell.selected).length,
    dayCount: total,
  }
}
