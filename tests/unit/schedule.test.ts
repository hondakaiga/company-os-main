/**
 * 出勤予定の検査。
 *
 * 全員がシフト制の会社では、この予定がそのまま「提出対象の日」になる。
 * 1 日ずれると、出勤した日が対象外になって未提出に気づけず、
 * 休んだ日が未提出として赤く残る。格子の作りと改らを数値で固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  buildScheduleMonth,
  copyDaysToMonth,
  datesInMonth,
  datesOfWeekdays,
} from '@/modules/performance/domain/schedule'
import {
  submissionStatus,
  type SubmissionException,
  type SubmissionTarget,
} from '@/modules/performance/domain/submission'

/** 2026 年 10 月。1 日は木曜、31 日まで。 */
const YEAR = 2026
const MONTH = 10
const TODAY = '2026-10-15'

describe('月の日付', () => {
  it('その月の日数ぶんだけ返す', () => {
    expect(datesInMonth(2026, 10)).toHaveLength(31)
    expect(datesInMonth(2026, 11)).toHaveLength(30)
    expect(datesInMonth(2026, 2)).toHaveLength(28)
    expect(datesInMonth(2028, 2)).toHaveLength(29)
  })

  it('先頭と末尾が月の初日と末日', () => {
    const dates = datesInMonth(2026, 10)
    expect(dates[0]).toBe('2026-10-01')
    expect(dates[dates.length - 1]).toBe('2026-10-31')
  })
})

describe('曜日でまとめて選ぶ', () => {
  it('月〜金だけを返す', () => {
    const dates = datesOfWeekdays(YEAR, MONTH, ['mon', 'tue', 'wed', 'thu', 'fri'])
    // 2026-10-03 は土曜、2026-10-04 は日曜
    expect(dates).toContain('2026-10-01')
    expect(dates).toContain('2026-10-02')
    expect(dates).not.toContain('2026-10-03')
    expect(dates).not.toContain('2026-10-04')
    expect(dates).toHaveLength(22)
  })

  it('土日だけを返す', () => {
    const dates = datesOfWeekdays(YEAR, MONTH, ['sat', 'sun'])
    expect(dates).toContain('2026-10-03')
    expect(dates).toContain('2026-10-04')
    expect(dates).not.toContain('2026-10-05')
    expect(dates).toHaveLength(9)
  })

  it('平日と土日を合わせるとその月のすべての日になる', () => {
    const weekday = datesOfWeekdays(YEAR, MONTH, ['mon', 'tue', 'wed', 'thu', 'fri'])
    const weekend = datesOfWeekdays(YEAR, MONTH, ['sat', 'sun'])
    expect(weekday.length + weekend.length).toBe(31)
  })
})

describe('前月と同じにする', () => {
  it('同じ日付を次の月に移す', () => {
    const previous = ['2026-09-01', '2026-09-15', '2026-09-30']
    expect(copyDaysToMonth(previous, 2026, 10)).toEqual([
      '2026-10-01',
      '2026-10-15',
      '2026-10-30',
    ])
  })

  it('30・31 日は 2 月に移さない', () => {
    expect(copyDaysToMonth(['2026-01-31'], 2026, 2)).toEqual([])
    expect(copyDaysToMonth(['2026-01-28'], 2026, 2)).toEqual(['2026-02-28'])
  })

  it('重複は 1 つにまとめ、日付順に並べる', () => {
    expect(copyDaysToMonth(['2026-09-10', '2026-09-02', '2026-09-10'], 2026, 10)).toEqual([
      '2026-10-02',
      '2026-10-10',
    ])
  })

  it('前月が空なら空のまま', () => {
    expect(copyDaysToMonth([], 2026, 10)).toEqual([])
  })
})

describe('カレンダーの格子', () => {
  const empty = buildScheduleMonth({
    year: YEAR,
    month: MONTH,
    today: TODAY,
    selected: new Set(),
  })

  it('月曜はじまりで、10 月 1 日（木）の前に 3 つの空きが入る', () => {
    const first = empty.weeks[0]
    expect(first?.slice(0, 3)).toEqual([null, null, null])
    expect(first?.[3]?.date).toBe('2026-10-01')
    expect(first?.[3]?.weekday).toBe('thu')
  })

  it('どの週も 7 マスある', () => {
    for (const week of empty.weeks) expect(week).toHaveLength(7)
  })

  it('月の日がすべて 1 回ずつ入る', () => {
    const dates = empty.weeks.flat().filter((cell) => cell !== null).map((cell) => cell.date)
    expect(dates).toHaveLength(31)
    expect(new Set(dates).size).toBe(31)
  })

  it('選んだ日に印が付き、数が合う', () => {
    const calendar = buildScheduleMonth({
      year: YEAR,
      month: MONTH,
      today: TODAY,
      selected: new Set(['2026-10-01', '2026-10-02', '2026-10-31']),
    })

    expect(calendar.selectedCount).toBe(3)
    expect(calendar.dayCount).toBe(31)

    const selected = calendar.weeks
      .flat()
      .filter((cell) => cell !== null && cell.selected)
      .map((cell) => cell?.date)
    expect(selected).toEqual(['2026-10-01', '2026-10-02', '2026-10-31'])
  })

  it('その月に無い日を渡しても数に入らない', () => {
    const calendar = buildScheduleMonth({
      year: YEAR,
      month: MONTH,
      today: TODAY,
      selected: new Set(['2026-09-30', '2026-11-01']),
    })
    expect(calendar.selectedCount).toBe(0)
  })

  it('今日と過去の日を区別する', () => {
    const cells = empty.weeks.flat().filter((cell) => cell !== null)
    const today = cells.find((cell) => cell.date === TODAY)
    const past = cells.find((cell) => cell.date === '2026-10-01')
    const future = cells.find((cell) => cell.date === '2026-10-31')

    expect(today?.isToday).toBe(true)
    expect(today?.isPast).toBe(false)
    expect(past?.isPast).toBe(true)
    expect(future?.isPast).toBe(false)
  })
})

/**
 * 提出状況との突き合わせ。
 *
 * 画面の見た目ではなく「予定を入れた日だけが提出対象になる」ことを確かめる。
 * ここが崩れると、シフト制の会社の提出状況が丸ごと信用できなくなる。
 */
describe('出勤予定で決める人の提出状況', () => {
  const shift = (overrides: Partial<SubmissionTarget> = {}): SubmissionTarget => ({
    memberId: 'a',
    displayName: '本田',
    isRequired: true,
    // 曜日は毎日のままでも、usesSchedule が立っていれば見ない
    weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
    usesSchedule: true,
    note: null,
    ...overrides,
  })

  const planned: SubmissionException[] = [{ memberId: 'a', isRequired: true, note: null }]

  it('予定が入っていない日は対象外（未提出にしない）', () => {
    const summary = submissionStatus([shift()], [], [], 'wed', [])
    expect(summary.rows[0]?.state).toBe('excluded')
    expect(summary.targetCount).toBe(0)
  })

  it('予定を入れた日に記録が無ければ未提出', () => {
    const summary = submissionStatus([shift()], [], [], 'wed', planned)
    expect(summary.rows[0]?.state).toBe('not_submitted')
    expect(summary.notSubmitted).toHaveLength(1)
  })

  it('予定を入れた日に記録があれば提出済み', () => {
    const summary = submissionStatus(
      [shift()],
      [{ memberId: 'a', worked: true }],
      [],
      'wed',
      planned,
    )
    expect(summary.rows[0]?.state).toBe('submitted_worked')
  })

  it('提出対象から外れている人は、予定を入れても対象外', () => {
    const summary = submissionStatus([shift({ isRequired: false })], [], [], 'wed', [])
    expect(summary.rows[0]?.state).toBe('excluded')
  })

  it('曜日で決める人は、これまでどおり曜日で決まる', () => {
    const byWeekday = shift({ usesSchedule: false, weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] })
    expect(submissionStatus([byWeekday], [], [], 'wed', []).rows[0]?.state).toBe('not_submitted')
    expect(submissionStatus([byWeekday], [], [], 'sat', []).rows[0]?.state).toBe('excluded')
  })

  it('曜日で決める人でも、その日の設定が最優先', () => {
    const byWeekday = shift({ usesSchedule: false, weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'] })
    const excluded: SubmissionException[] = [{ memberId: 'a', isRequired: false, note: '有給' }]
    const summary = submissionStatus([byWeekday], [], [], 'wed', excluded)
    expect(summary.rows[0]?.state).toBe('excluded')
    expect(summary.rows[0]?.note).toBe('有給')
  })
})
