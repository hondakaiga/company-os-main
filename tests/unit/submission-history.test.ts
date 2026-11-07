import { describe, expect, it } from 'vitest'

import { buildSubmissionHistory } from '@/modules/performance/domain/submission-history'
import type { SubmissionTarget } from '@/modules/performance/domain/submission'

// 2026-11-02（月）〜 11-08（日）
const dates = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08']

const weekdayPerson: SubmissionTarget = {
  memberId: 'a',
  displayName: '平日の人',
  isRequired: true,
  weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  usesSchedule: false,
  note: null,
}
const shiftPerson: SubmissionTarget = { ...weekdayPerson, memberId: 'b', displayName: 'シフトの人', weekdays: [], usesSchedule: true }

const history = buildSubmissionHistory({
  targets: [weekdayPerson, shiftPerson],
  dates,
  today: '2026-11-06',
  records: [
    // 当日 21:03 に提出
    { id: 'd1', memberId: 'a', workDate: '2026-11-02', worked: true, submittedAt: '2026-11-02T12:03:00Z' },
    // 翌日 0:10（日本時間）に提出 = 遅れ
    { id: 'd2', memberId: 'a', workDate: '2026-11-03', worked: false, submittedAt: '2026-11-03T15:10:00Z' },
    // 23:59 = 当日中なので遅れではない
    { id: 'd3', memberId: 'a', workDate: '2026-11-05', worked: true, submittedAt: '2026-11-05T14:59:00Z' },
    // シフトの人: 予定の無い日に出した
    { id: 'd4', memberId: 'b', workDate: '2026-11-04', worked: true, submittedAt: '2026-11-04T12:00:00Z' },
  ],
  exceptions: [
    // シフトの人の出勤予定（11/02・11/05）
    { memberId: 'b', workDate: '2026-11-02', isRequired: true, note: null },
    { memberId: 'b', workDate: '2026-11-05', isRequired: true, note: null },
    // 平日の人: 11/04 は管理者が対象外にした
    { memberId: 'a', workDate: '2026-11-04', isRequired: false, note: '有休' },
  ],
})

const stateOf = (memberId: string) =>
  history.find((row) => row.memberId === memberId)?.cells.map((cell) => cell.state)

describe('提出履歴', () => {
  it('日ごとの状態（今日でまだの日は pending、これからの日は future）', () => {
    expect(stateOf('a')).toEqual([
      'submitted_worked',
      'submitted_not_worked',
      'excluded',
      'submitted_worked',
      'pending',
      'future',
      'future',
    ])
    expect(stateOf('b')).toEqual([
      'not_submitted',
      'excluded',
      'submitted_worked',
      'not_submitted',
      'excluded',
      'future',
      'future',
    ])
  })

  it('提出率は出すべき日だけで数える（今日の未提出・対象外の日に出した分は数えない）', () => {
    const a = history.find((row) => row.memberId === 'a')
    expect(a).toMatchObject({ targetDays: 3, submittedDays: 3, notSubmittedDays: 0, rate: 100 })
    const b = history.find((row) => row.memberId === 'b')
    expect(b).toMatchObject({ targetDays: 2, submittedDays: 0, notSubmittedDays: 2, rate: 0 })
    expect(b?.cells[2]).toMatchObject({ isTarget: false, dayId: 'd4' })
  })

  it('遅れて提出は、日本時間で翌日以降に出したもの', () => {
    const a = history.find((row) => row.memberId === 'a')
    expect(a?.cells.map((cell) => cell.late)).toEqual([false, true, false, false, false, false, false])
    expect(a?.lateDays).toBe(1)
  })

  it('提出率は切り捨て（未提出が 1 日でもあれば 100% にしない）', () => {
    const many = buildSubmissionHistory({
      targets: [{ ...weekdayPerson, weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }],
      dates: Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`),
      today: '2026-10-01',
      records: Array.from({ length: 29 }, (_, i) => ({
        id: `x${i}`,
        memberId: 'a',
        workDate: `2026-09-${String(i + 1).padStart(2, '0')}`,
        worked: true,
        submittedAt: `2026-09-${String(i + 1).padStart(2, '0')}T10:00:00Z`,
      })),
      exceptions: [],
    })
    expect(many[0]).toMatchObject({ targetDays: 30, submittedDays: 29, rate: 96 })
  })
})
