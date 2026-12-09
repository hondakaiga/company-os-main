import { describe, expect, it } from 'vitest'

import { EMPTY_PRESET, transpose, type ShiftMember } from '@/modules/performance/domain/shift-import'
import {
  cellA1,
  columnLetter,
  decideLeaveWrite,
  gridFromValues,
  locateLeaveCell,
  pickSheetTitle,
  sheetNameFor,
} from '@/modules/performance/domain/shift-sheet'

const members: ShiftMember[] = [
  { id: 'm1', displayName: '山田 太郎', displayNameKana: null, employeeCode: null },
  { id: 'm2', displayName: '佐藤 花子', displayNameKana: null, employeeCode: null },
]

const header = ['名前', ...Array.from({ length: 31 }, (_, i) => `${i + 1}`)]
const sheet = gridFromValues([
  ['12月シフト'],
  header,
  ['山田', ...Array<string>(31).fill('○')],
  ['佐藤', '休', '早', 3],
])

describe('sheetNameFor', () => {
  it('年・月・2 桁の月を置き換える', () => {
    expect(sheetNameFor('{year}年{month}月', 2026, 12)).toBe('2026年12月')
    expect(sheetNameFor('{year}{mm}', 2027, 1)).toBe('202701')
  })
})

describe('pickSheetTitle', () => {
  it('月の名前のシートを選ぶ（1月と11月を取り違えない）', () => {
    expect(pickSheetTitle(['11月', '12月', '1月'], 2026, 12, null)).toBe('12月')
    expect(pickSheetTitle(['1月', '11月', '12月'], 2027, 1, null)).toBe('1月')
  })
  it('年の入った名前を優先する', () => {
    expect(pickSheetTitle(['2026年11月', '2026年12月'], 2026, 12, null)).toBe('2026年12月')
    expect(pickSheetTitle(['2026/12', '2027/01'], 2027, 1, null)).toBe('2027/01')
    expect(pickSheetTitle(['2026年1月', '2026年11月'], 2026, 1, null)).toBe('2026年1月')
  })
  it('1 枚だけならそれ、決められなければ null', () => {
    expect(pickSheetTitle(['シフト'], 2026, 12, null)).toBe('シフト')
    expect(pickSheetTitle(['A', 'B'], 2026, 12, null)).toBeNull()
  })
  it('決まりがあれば、その名前だけ（全角・空白の違いは見ない）', () => {
    expect(pickSheetTitle(['１２月 ', '11月'], 2026, 12, '{month}月')).toBe('１２月 ')
    expect(pickSheetTitle(['11月'], 2026, 12, '{month}月')).toBeNull()
  })
})

describe('cellA1', () => {
  it('列名と、クォートしたシート名', () => {
    expect(columnLetter(0)).toBe('A')
    expect(columnLetter(26)).toBe('AA')
    expect(cellA1("it's", 2, 27)).toBe("'it''s'!AB3")
  })
})

describe('gridFromValues', () => {
  it('行の長さをそろえ、数値を文字にする', () => {
    expect(sheet[3]).toHaveLength(32)
    expect(sheet[3]![3]).toBe('3')
  })
})

describe('locateLeaveCell', () => {
  it('1 行が 1 人の表で、その人のその日のマスを返す', () => {
    const found = locateLeaveCell({ grid: sheet, year: 2026, month: 12, day: 5, memberId: 'm1', members, preset: EMPTY_PRESET })
    expect(found).toMatchObject({ ok: true, row: 2, col: 5, value: '○' })
  })
  it('1 列が 1 人の表でも、元のシートの位置を返す', () => {
    const found = locateLeaveCell({ grid: transpose(sheet), year: 2026, month: 12, day: 2, memberId: 'm2', members, preset: EMPTY_PRESET })
    expect(found).toMatchObject({ ok: true, row: 2, col: 3, value: '早' })
  })
  it('名前が無ければ member_not_found', () => {
    const found = locateLeaveCell({ grid: sheet, year: 2026, month: 12, day: 5, memberId: 'mX', members, preset: EMPTY_PRESET })
    expect(found).toEqual({ ok: false, reason: 'member_not_found' })
  })
  it('別の月の表なら layout_not_found', () => {
    const found = locateLeaveCell({ grid: [['名前', '11/1', '11/2']], year: 2026, month: 12, day: 1, memberId: 'm1', members, preset: EMPTY_PRESET })
    expect(found).toEqual({ ok: false, reason: 'layout_not_found' })
  })
})

describe('decideLeaveWrite', () => {
  it('空欄は書く・休みの記号はそのまま・出勤の記号は上書きしない', () => {
    expect(decideLeaveWrite('', {}, false)).toBe('write')
    expect(decideLeaveWrite('公休', {}, false)).toBe('already_off')
    expect(decideLeaveWrite('早', {}, false)).toBe('conflict')
    expect(decideLeaveWrite('早', {}, true)).toBe('write')
    expect(decideLeaveWrite('A', { A: 'off' }, false)).toBe('already_off')
  })
})
