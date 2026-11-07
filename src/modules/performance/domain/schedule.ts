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
export function weekdayIndex(date: string): number {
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

/**
 * その月の最初の「月曜〜日曜がそろった週」の 7 日（2026-11-06）。
 *
 * 「1 週目の曜日をくり返す」に使う。月の初めの欠けた週を使うと、
 * 前の月にはみ出した曜日の分が分からないため、そろった最初の週を見本にする。
 * どの月も 28 日以上あるので、そろった週は必ず 1 つはある。
 */
export function firstFullWeek(year: number, month: number): string[] {
  const dates = datesInMonth(year, month)
  const start = dates.findIndex((date) => weekdayIndex(date) === 0)
  return dates.slice(start, start + 7)
}

/**
 * 見本の週で選んだ曜日を、その月の全部の週にくり返した日（置き換える）。
 *
 * 見本の週で 1 日も選んでいなければ空を返す（画面ではボタンを押せなくする）。
 */
export function repeatWeekPattern(
  selected: ReadonlySet<string>,
  weekDates: readonly string[],
  year: number,
  month: number,
): string[] {
  const weekdays = weekDates
    .filter((date) => selected.has(date))
    .map((date) => WEEKDAYS[weekdayIndex(date)])
    .filter((weekday): weekday is Weekday => weekday !== undefined)
  if (weekdays.length === 0) return []
  return datesOfWeekdays(year, month, weekdays)
}

/**
 * なぞった日をまとめて付ける／外す（2026-11-06 利用者の指示
 * 「シフト（カレンダー）が手打ちがめんどい」→ なぞって選ぶ）。
 *
 * なぞり始めた日が外れていれば「付ける」、付いていれば「外す」。途中の日はすべて同じ向きにそろえる
 * （1 日ずつ反転させると、なぞった道すじが市松模様になって使えない）。
 * 変わらないときは同じ集まりを返す（画面を描き直さないため）。
 */
export function paintDates(
  selected: ReadonlySet<string>,
  dates: readonly string[],
  mode: 'add' | 'remove',
): ReadonlySet<string> {
  const changes = dates.filter((date) => (mode === 'add' ? !selected.has(date) : selected.has(date)))
  if (changes.length === 0) return selected
  const next = new Set(selected)
  for (const date of changes) {
    if (mode === 'add') next.add(date)
    else next.delete(date)
  }
  return next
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
