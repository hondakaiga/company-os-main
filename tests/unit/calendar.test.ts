/**
 * 月間カレンダーの検査。
 *
 * カレンダーは「空いているマス＝出していない日」として読まれる。
 * 対象外の日が未提出に見えると、毎月の半分が赤く埋まって誰も見なくなる。
 * 提出義務の判定の順序（個別設定 → 設定 → 曜日）を数値で固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  buildMonthCalendar,
  daysInMonth,
  type CalendarDayInput,
} from '@/modules/performance/domain/calendar'
import {
  ALL_WEEKDAYS,
  BUSINESS_WEEKDAYS,
  type SubmissionException,
} from '@/modules/performance/domain/submission'

const day = (date: string, worked: boolean, caseCount = 0): CalendarDayInput => ({
  workDate: date,
  worked,
  dayId: `id-${date}`,
  caseCount,
  entryCount: worked ? 1 : 0,
})

const exception = (date: string, isRequired: boolean): [string, SubmissionException] => [
  date,
  { memberId: 'a', isRequired, note: null },
]

/** 2026 年 10 月。1 日は木曜、31 日まで。 */
const base = {
  year: 2026,
  month: 10,
  today: '2026-10-15',
  setting: { isRequired: true, weekdays: ALL_WEEKDAYS },
  exceptions: new Map<string, SubmissionException>(),
  days: [] as CalendarDayInput[],
}

const cellOf = (calendar: ReturnType<typeof buildMonthCalendar>, date: string) =>
  calendar.weeks.flat().find((cell) => cell !== null && cell.date === date)

describe('月の形', () => {
  it('月の日数を正しく数える（うるう年を含む）', () => {
    expect(daysInMonth(2026, 10)).toBe(31)
    expect(daysInMonth(2026, 2)).toBe(28)
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2026, 4)).toBe(30)
  })

  it('月曜はじまりの格子になり、月の外は null で埋まる', () => {
    const calendar = buildMonthCalendar(base)
    // 2026-10-01 は木曜。月・火・水の 3 マスが空く
    expect(calendar.weeks[0]!.slice(0, 3).every((cell) => cell === null)).toBe(true)
    expect(calendar.weeks[0]![3]?.day).toBe(1)
    // どの週も 7 マス
    expect(calendar.weeks.every((week) => week.length === 7)).toBe(true)
  })

  it('その月の日がすべて 1 度だけ現れる', () => {
    const calendar = buildMonthCalendar(base)
    const days = calendar.weeks.flat().filter((cell) => cell !== null)
    expect(days).toHaveLength(31)
    expect(new Set(days.map((cell) => cell!.day)).size).toBe(31)
  })
})

describe('日ごとの状態', () => {
  it('記録があれば稼働あり・稼働なしに分かれる', () => {
    const calendar = buildMonthCalendar({
      ...base,
      days: [day('2026-10-01', true, 5), day('2026-10-02', false)],
    })
    expect(cellOf(calendar, '2026-10-01')?.state).toBe('worked')
    expect(cellOf(calendar, '2026-10-01')?.caseCount).toBe(5)
    expect(cellOf(calendar, '2026-10-02')?.state).toBe('not_worked')
  })

  it('今日より後の日は未提出にしない（まだ出す日が来ていない）', () => {
    const calendar = buildMonthCalendar(base)
    expect(cellOf(calendar, '2026-10-16')?.state).toBe('future')
    expect(cellOf(calendar, '2026-10-15')?.state).toBe('not_submitted')
  })

  it('提出対象の日に記録が無ければ未提出', () => {
    const calendar = buildMonthCalendar(base)
    expect(cellOf(calendar, '2026-10-05')?.state).toBe('not_submitted')
  })

  it('記録がある日は詳細へのリンクを持つ', () => {
    const calendar = buildMonthCalendar({ ...base, days: [day('2026-10-01', true)] })
    expect(cellOf(calendar, '2026-10-01')?.dayId).toBe('id-2026-10-01')
    expect(cellOf(calendar, '2026-10-02')?.dayId).toBeNull()
  })

  it('今日のマスに印が付く', () => {
    const calendar = buildMonthCalendar(base)
    expect(cellOf(calendar, '2026-10-15')?.isToday).toBe(true)
    expect(cellOf(calendar, '2026-10-14')?.isToday).toBe(false)
  })
})

describe('提出義務の判定（提出状況の画面と同じ順序）', () => {
  it('曜日で外れている日は対象外（未提出にしない）', () => {
    const calendar = buildMonthCalendar({
      ...base,
      setting: { isRequired: true, weekdays: BUSINESS_WEEKDAYS },
    })
    // 2026-10-03 は土曜
    expect(cellOf(calendar, '2026-10-03')?.state).toBe('excluded')
    // 2026-10-05 は月曜
    expect(cellOf(calendar, '2026-10-05')?.state).toBe('not_submitted')
  })

  it('提出設定が未設定の人は全日が対象外', () => {
    const calendar = buildMonthCalendar({ ...base, setting: null })
    expect(calendar.counts.not_submitted).toBe(0)
  })

  it('提出対象から外された人も全日が対象外', () => {
    const calendar = buildMonthCalendar({
      ...base,
      setting: { isRequired: false, weekdays: ALL_WEEKDAYS },
    })
    expect(calendar.counts.not_submitted).toBe(0)
  })

  it('個別設定は曜日より強い（その日だけ対象外にできる）', () => {
    const calendar = buildMonthCalendar({
      ...base,
      exceptions: new Map([exception('2026-10-05', false)]),
    })
    expect(cellOf(calendar, '2026-10-05')?.state).toBe('excluded')
  })

  it('個別設定は「対象外の曜日を対象にする」こともできる', () => {
    const calendar = buildMonthCalendar({
      ...base,
      setting: { isRequired: true, weekdays: BUSINESS_WEEKDAYS },
      exceptions: new Map([exception('2026-10-03', true)]),
    })
    // 土曜だが、その日は対象
    expect(cellOf(calendar, '2026-10-03')?.state).toBe('not_submitted')
  })

  it('対象外にした日に実績があれば、稼働として出る（集計は変えない）', () => {
    const calendar = buildMonthCalendar({
      ...base,
      exceptions: new Map([exception('2026-10-05', false)]),
      days: [day('2026-10-05', true, 3)],
    })
    expect(cellOf(calendar, '2026-10-05')?.state).toBe('worked')
    expect(cellOf(calendar, '2026-10-05')?.caseCount).toBe(3)
  })
})

describe('日数の集計', () => {
  it('状態ごとの日数が月の日数に一致する', () => {
    const calendar = buildMonthCalendar({
      ...base,
      days: [day('2026-10-01', true), day('2026-10-02', false)],
    })
    const total = Object.values(calendar.counts).reduce((sum, value) => sum + value, 0)
    expect(total).toBe(31)
    expect(calendar.counts.worked).toBe(1)
    expect(calendar.counts.not_worked).toBe(1)
  })
})
