import { describe, expect, it } from 'vitest'

import {
  parseMemberSort,
  sortMembers,
  type MemberSortKey,
} from '@/modules/performance/domain/member-sort'

const rows: Array<MemberSortKey & { id: string }> = [
  { id: 'tanaka', reading: 'たなか はなこ', productivity: 2.5, cases: 10, workedDays: 4 },
  { id: 'abe', reading: 'あべ じろう', productivity: null, cases: 0, workedDays: 0 },
  { id: 'kato', reading: 'カトウ ゆう', productivity: 3.1, cases: 12, workedDays: 4 },
  { id: 'ueda', reading: 'うえだ', productivity: 2.5, cases: 20, workedDays: 8 },
  { id: 'noname', reading: '', productivity: 1, cases: 1, workedDays: 1 },
]
const ids = (sorted: readonly { id: string }[]) => sorted.map((row) => row.id)

describe('社員別の表の並べ方', () => {
  it('?sort= を読む。知らない値は生産性の高い順', () => {
    expect(parseMemberSort('kana')).toBe('kana')
    expect(parseMemberSort('cases')).toBe('cases')
    expect(parseMemberSort('worked')).toBe('worked')
    expect(parseMemberSort(undefined)).toBe('productivity')
    expect(parseMemberSort('x')).toBe('productivity')
  })

  it('生産性の高い順。同じ値はあいうえお順、生産性の出ない人は最後', () => {
    expect(ids(sortMembers(rows, 'productivity', (row) => row))).toEqual([
      'kato',
      'ueda',
      'tanaka',
      'noname',
      'abe',
    ])
  })

  it('あいうえお順。カタカナもひらがなと同じ並びで、よみの無い人は最後', () => {
    expect(ids(sortMembers(rows, 'kana', (row) => row))).toEqual(['abe', 'ueda', 'kato', 'tanaka', 'noname'])
  })

  it('案件数・稼働日数の多い順', () => {
    expect(ids(sortMembers(rows, 'cases', (row) => row))).toEqual(['ueda', 'kato', 'tanaka', 'noname', 'abe'])
    expect(ids(sortMembers(rows, 'worked', (row) => row))).toEqual(['ueda', 'kato', 'tanaka', 'noname', 'abe'])
  })

  it('元の配列は変えない', () => {
    const before = ids(rows)
    sortMembers(rows, 'kana', (row) => row)
    expect(ids(rows)).toEqual(before)
  })
})
