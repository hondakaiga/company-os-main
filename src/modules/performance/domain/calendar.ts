/**
 * 月間カレンダーの組み立て（純粋関数）。
 *
 * 【なぜ表とは別にカレンダーを出すか】
 *   日ごとの表は「出した日」しか並ばない。出していない日は行が無いので、
 *   抜けを見つけるには日付を目で追って引き算することになる。
 *   カレンダーなら、空いているマスがそのまま「出していない日」になる。
 *
 * 【提出義務の判定はここでも同じ順序】
 *   ① その日の個別設定（管理者が直接決めた）
 *   ② 提出設定の is_required
 *   ③ 曜日
 *   提出状況の画面（domain/submission.ts）と同じ順序にそろえる。
 *   ここだけ順序が違うと、カレンダーは「対象外」なのに提出状況は「未提出」という
 *   食い違いが起き、どちらが正しいのか誰にも分からなくなる。
 *
 * 【未来の日は未提出にしない】
 *   明日の分をまだ出していないのは当たり前である。
 *   今日より後の日は「これから」として、未提出とは区別する。
 *
 * 【現在時刻を受け取る】
 *   ドメイン層は Date.now を使わない。JST の今日は呼び出し側が渡す。
 */

import { WEEKDAYS, type SubmissionException, type Weekday } from './submission'

export type CalendarState =
  /** 稼働あり（件数がある、または明細が無くても稼働した日） */
  | 'worked'
  /** 稼働なしとして提出した日 */
  | 'not_worked'
  /** 提出対象なのに記録が無い日（今日まで） */
  | 'not_submitted'
  /** 提出対象でない日（曜日・設定・個別設定のいずれかによる） */
  | 'excluded'
  /** 今日より後の日 */
  | 'future'

export const CALENDAR_STATE_LABELS: Record<CalendarState, string> = {
  worked: '稼働',
  not_worked: '休み',
  not_submitted: '未提出',
  excluded: '対象外',
  // 未来の日は何も書かない。まだ来ていない日に文字を出すと、
  // 月の後半がすべて埋まって「見るところ」が分からなくなる。
  future: '',
}

export interface CalendarDayInput {
  /** 'YYYY-MM-DD' */
  workDate: string
  worked: boolean
  /** 実績の詳細へのリンクに使う。 */
  dayId: string
  /** マスに出す数字（案件数）。 */
  caseCount: number
  /** 明細の件数（0 なら成果が無かった日）。 */
  entryCount: number
}

export interface CalendarCell {
  /** 'YYYY-MM-DD' */
  date: string
  /** 1〜31 */
  day: number
  weekday: Weekday
  state: CalendarState
  caseCount: number
  entryCount: number
  dayId: string | null
  /** その日が今日か。 */
  isToday: boolean
}

export interface MonthCalendar {
  /** 月曜はじまりの週の並び。月の外の日は null。 */
  weeks: Array<Array<CalendarCell | null>>
  /** 状態ごとの日数（凡例の横に出す）。 */
  counts: Record<CalendarState, number>
}

export interface CalendarInput {
  year: number
  month: number
  /** JST の今日（'YYYY-MM-DD'）。 */
  today: string
  /** 提出設定。無ければ（未設定）すべて対象外として扱う。 */
  setting: {
    isRequired: boolean
    weekdays: readonly Weekday[]
    /** true = 出勤予定で決める。曜日は見ず、予定の無い日は対象外。 */
    usesSchedule?: boolean
  } | null
  /** その月の個別設定（日付をキーにする）。 */
  exceptions: ReadonlyMap<string, SubmissionException>
  days: readonly CalendarDayInput[]
}

/** その月の日数。 */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function formatDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** 月曜を 0 とした曜日の位置。 */
function weekdayIndex(date: string): number {
  const parsed = new Date(`${date}T00:00:00Z`)
  // getUTCDay(): 0 = 日曜。月曜はじまりにそろえる。
  return (parsed.getUTCDay() + 6) % 7
}

export function buildMonthCalendar(input: CalendarInput): MonthCalendar {
  const total = daysInMonth(input.year, input.month)
  const byDate = new Map(input.days.map((day) => [day.workDate, day]))

  const cells: CalendarCell[] = []

  for (let day = 1; day <= total; day += 1) {
    const date = formatDate(input.year, input.month, day)
    const index = weekdayIndex(date)
    const weekday = WEEKDAYS[index] ?? 'mon'
    const record = byDate.get(date)
    const exception = input.exceptions.get(date)

    const required = ((): boolean => {
      // ① その日の個別設定が最優先
      if (exception !== undefined) return exception.isRequired
      // ② 提出設定が無い、または対象外
      if (input.setting === null || !input.setting.isRequired) return false
      // ③ 出勤予定で決める人は、予定（＝①の行）が無い日は対象外
      if (input.setting.usesSchedule === true) return false
      // ④ 曜日
      return input.setting.weekdays.includes(weekday)
    })()

    const state = ((): CalendarState => {
      if (record !== undefined) return record.worked ? 'worked' : 'not_worked'
      if (date > input.today) return 'future'
      if (!required) return 'excluded'
      return 'not_submitted'
    })()

    cells.push({
      date,
      day,
      weekday,
      state,
      caseCount: record?.caseCount ?? 0,
      entryCount: record?.entryCount ?? 0,
      dayId: record?.dayId ?? null,
      isToday: date === input.today,
    })
  }

  // 月曜はじまりの格子にする。先頭と末尾の空きは null で埋める。
  const weeks: Array<Array<CalendarCell | null>> = []
  let week: Array<CalendarCell | null> = Array.from(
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

  const counts: Record<CalendarState, number> = {
    worked: 0,
    not_worked: 0,
    not_submitted: 0,
    excluded: 0,
    future: 0,
  }
  for (const cell of cells) counts[cell.state] += 1

  return { weeks, counts }
}
