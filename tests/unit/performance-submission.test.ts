/**
 * 提出状況の判定の検査。
 *
 * 移植元のシステムは「未提出」と「稼働なしを提出した」を区別できなかった。
 * ここを間違えると提出状況の画面が使えなくなるため、4 つの状態すべてを固定する。
 * 加えて「提出設定が未設定の人」が未提出に混ざらないことを確かめる
 * （混ざると経理担当や閲覧専用の人が毎日未提出として並ぶ）。
 */

import { describe, expect, it } from 'vitest'

import {
  ALL_WEEKDAYS,
  BUSINESS_WEEKDAYS,
  describeWeekdays,
  normaliseWeekdays,
  submissionStatus,
  weekdayOf,
  type DayRecord,
  type SubmissionException,
  type SubmissionTarget,
  type Weekday,
} from '@/modules/performance/domain/submission'

const target = (
  memberId: string,
  overrides: Partial<SubmissionTarget> = {},
): SubmissionTarget => ({
  memberId,
  displayName: memberId,
  isRequired: true,
  weekdays: ALL_WEEKDAYS,
  usesSchedule: false,
  note: null,
  ...overrides,
})

const day = (memberId: string, worked: boolean): DayRecord => ({ memberId, worked })

const exception = (
  memberId: string,
  isRequired: boolean,
  note: string | null = null,
): SubmissionException => ({ memberId, isRequired, note })

describe('曜日の判定', () => {
  it.each([
    ['2026-10-05', 'mon'],
    ['2026-10-06', 'tue'],
    ['2026-10-07', 'wed'],
    ['2026-10-08', 'thu'],
    ['2026-10-09', 'fri'],
    ['2026-10-10', 'sat'],
    ['2026-10-11', 'sun'],
  ])('%s は %s', (date, expected) => {
    expect(weekdayOf(date)).toBe(expected)
  })

  it('形式が不正なら null（例外を投げない）', () => {
    expect(weekdayOf('2026/10/05')).toBeNull()
    expect(weekdayOf('')).toBeNull()
    expect(weekdayOf('2026-13-45')).toBeNull()
  })
})

describe('曜日の整形', () => {
  it('不正な値を落とし、曜日順に並べ、重複を除く', () => {
    expect(normaliseWeekdays(['fri', 'mon', 'mon', 'xxx', 1, null])).toEqual(['mon', 'fri'])
  })

  it('全曜日なら「毎日」と表示する', () => {
    expect(describeWeekdays(ALL_WEEKDAYS)).toBe('毎日')
  })

  it('平日のみなら曜日を並べる', () => {
    expect(describeWeekdays(BUSINESS_WEEKDAYS)).toBe('月・火・水・木・金')
  })

  it('空なら「なし」', () => {
    expect(describeWeekdays([])).toBe('なし')
  })
})

describe('提出状況', () => {
  const monday: Weekday = 'mon'

  it('記録が無い人は未提出', () => {
    const result = submissionStatus([target('a')], [], [], monday)
    expect(result.notSubmitted.map((row) => row.memberId)).toEqual(['a'])
    expect(result.targetCount).toBe(1)
  })

  it('worked = true は「稼働ありで提出」', () => {
    const result = submissionStatus([target('a')], [day('a', true)], [], monday)
    expect(result.submittedWorked.map((row) => row.memberId)).toEqual(['a'])
    expect(result.notSubmitted).toHaveLength(0)
  })

  it('worked = false は「稼働なしで提出」。未提出には数えない', () => {
    const result = submissionStatus([target('a')], [day('a', false)], [], monday)
    expect(result.submittedNotWorked.map((row) => row.memberId)).toEqual(['a'])
    expect(result.notSubmitted).toHaveLength(0)
    // 稼働なしも「提出した」ので対象人数に含まれる
    expect(result.targetCount).toBe(1)
  })

  it('3 つの状態が同時に並ぶ', () => {
    const result = submissionStatus(
      [target('a'), target('b'), target('c')],
      [day('b', true), day('c', false)],
      [],
      monday,
    )
    expect(result.notSubmitted.map((r) => r.memberId)).toEqual(['a'])
    expect(result.submittedWorked.map((r) => r.memberId)).toEqual(['b'])
    expect(result.submittedNotWorked.map((r) => r.memberId)).toEqual(['c'])
    expect(result.targetCount).toBe(3)
  })

  it('is_required が false の人は対象外（未提出に数えない）', () => {
    const result = submissionStatus([target('a', { isRequired: false })], [], [], monday)
    expect(result.excluded.map((r) => r.memberId)).toEqual(['a'])
    expect(result.notSubmitted).toHaveLength(0)
    expect(result.targetCount).toBe(0)
  })

  it('その曜日が対象でない人はその日だけ対象外', () => {
    const weekdayOnly = target('a', { weekdays: BUSINESS_WEEKDAYS })

    // 月曜は対象
    const onMonday = submissionStatus([weekdayOnly], [], [], 'mon')
    expect(onMonday.notSubmitted.map((r) => r.memberId)).toEqual(['a'])

    // 土曜は対象外
    const onSaturday = submissionStatus([weekdayOnly], [], [], 'sat')
    expect(onSaturday.excluded.map((r) => r.memberId)).toEqual(['a'])
    expect(onSaturday.notSubmitted).toHaveLength(0)
    expect(onSaturday.targetCount).toBe(0)
  })

  it('対象外の曜日でも提出していれば提出として扱う', () => {
    // 土曜は対象外だが本人が出した場合。状態は「対象外」のままにする
    // （対象外の日の提出を未提出の集計に混ぜないため）
    const result = submissionStatus(
      [target('a', { weekdays: BUSINESS_WEEKDAYS })],
      [day('a', true)],
      [],
      'sat',
    )
    expect(result.excluded.map((r) => r.memberId)).toEqual(['a'])
  })

  it('提出設定が未設定の人は別枠。未提出にも対象外にも混ざらない', () => {
    const result = submissionStatus(
      [target('a')],
      [],
      [{ memberId: 'z', displayName: '新入社員' }],
      monday,
    )
    expect(result.unset.map((r) => r.memberId)).toEqual(['z'])
    expect(result.notSubmitted.map((r) => r.memberId)).toEqual(['a'])
    expect(result.excluded).toHaveLength(0)
    expect(result.rows.map((r) => r.memberId)).toEqual(['a'])
    // 未設定の人は対象人数に数えない
    expect(result.targetCount).toBe(1)
  })

  it('管理者のメモが行に残る（なぜ対象外なのかを画面で見られる）', () => {
    const result = submissionStatus(
      [target('a', { isRequired: false, note: '経理担当のため対象外' })],
      [],
      [],
      monday,
    )
    expect(result.excluded[0]?.note).toBe('経理担当のため対象外')
  })

  it('対象者が 0 人でも落ちない', () => {
    const result = submissionStatus([], [], [], monday)
    expect(result.targetCount).toBe(0)
    expect(result.rows).toHaveLength(0)
  })

  it('対象でない人の記録は無視する（退職者の記録が混ざらない）', () => {
    const result = submissionStatus([target('a')], [day('a', true), day('retired', true)], [], monday)
    expect(result.rows).toHaveLength(1)
    expect(result.submittedWorked.map((r) => r.memberId)).toEqual(['a'])
  })
})

/**
 * 日単位の例外。
 *
 * シフトが不定の人は曜日では決められない。曜日の設定だけだと休みの日が
 * すべて「未提出」として並び、提出状況の画面が使われなくなる。
 * 例外は曜日の設定よりも、提出対象かどうかの設定よりも強い。
 */
describe('日を指定した個別設定', () => {
  const monday: Weekday = 'mon'

  it('その日を対象外にすると、未提出に出ない', () => {
    const result = submissionStatus([target('a')], [], [], monday, [exception('a', false)])
    expect(result.notSubmitted).toHaveLength(0)
    expect(result.excluded.map((r) => r.memberId)).toEqual(['a'])
    expect(result.targetCount).toBe(0)
  })

  it('曜日で対象外の日でも、対象にできる（休日に出てもらった日）', () => {
    const result = submissionStatus(
      [target('a', { weekdays: BUSINESS_WEEKDAYS })],
      [],
      [],
      'sun',
      [exception('a', true)],
    )
    expect(result.excluded).toHaveLength(0)
    expect(result.notSubmitted.map((r) => r.memberId)).toEqual(['a'])
  })

  it('そもそも提出対象でない人でも、その日だけ対象にできる', () => {
    const result = submissionStatus(
      [target('a', { isRequired: false })],
      [],
      [],
      monday,
      [exception('a', true)],
    )
    expect(result.notSubmitted.map((r) => r.memberId)).toEqual(['a'])
  })

  it('対象外にしても、提出済みの記録は提出済みのまま出る', () => {
    // 対象外にした日に実績が入っていたら、それは提出された事実として残す。
    // 集計からも外れない（例外は提出状況の見え方だけを変える）。
    const result = submissionStatus(
      [target('a')],
      [day('a', true)],
      [],
      monday,
      [exception('a', false)],
    )
    expect(result.excluded.map((r) => r.memberId)).toEqual(['a'])
    expect(result.submittedWorked).toHaveLength(0)
  })

  it('例外の理由が行に出る（なぜこの日だけ扱いが違うのかが分かる）', () => {
    const result = submissionStatus([target('a', { note: '平日のみ' })], [], [], monday, [
      exception('a', false, '有給'),
    ])
    expect(result.excluded[0]?.note).toBe('有給')
  })

  it('例外のある人だけが影響を受ける', () => {
    const result = submissionStatus(
      [target('a'), target('b')],
      [],
      [],
      monday,
      [exception('a', false)],
    )
    expect(result.excluded.map((r) => r.memberId)).toEqual(['a'])
    expect(result.notSubmitted.map((r) => r.memberId)).toEqual(['b'])
  })

  it('例外を渡さなければ、これまでどおりの判定になる', () => {
    const withEmpty = submissionStatus([target('a')], [], [], monday, [])
    const without = submissionStatus([target('a')], [], [], monday)
    expect(withEmpty).toEqual(without)
  })
})
