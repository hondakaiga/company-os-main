/**
 * 年月の扱いの検査。
 *
 * 集計期間を 1 日間違えると、月初や月末の経費が集計から落ちる。
 * 落ちても画面はエラーを出さず、ただ合計が小さくなるだけなので気づけない。
 * 境界（1 月・12 月・閏年・月末）をここで固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  daysInMonth,
  formatYearMonth,
  monthRange,
  monthTimestampRange,
  nextYearMonth,
  parseYearMonth,
  previousYearMonth,
  recentYearMonths,
  todayInJst,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'

describe('parseYearMonth', () => {
  it('YYYY-MM を受け付ける', () => {
    expect(parseYearMonth('2026-08')).toEqual({ year: 2026, month: 8 })
  })

  it('前後の空白は無視する', () => {
    expect(parseYearMonth(' 2026-01 ')).toEqual({ year: 2026, month: 1 })
  })

  it.each(['2026-13', '2026-00', '1999-12', '2101-01'])('範囲外は受け付けない: %s', (value) => {
    expect(parseYearMonth(value)).toBeNull()
  })

  it.each(['2026-8', '2026/08', '202608', '', 'abc'])('形式違いは受け付けない: %s', (value) => {
    expect(parseYearMonth(value)).toBeNull()
  })

  it.each([null, undefined, 42, {}])('文字列以外は受け付けない', (value) => {
    expect(parseYearMonth(value)).toBeNull()
  })
})

describe('monthRange', () => {
  it('月末日まで含める', () => {
    expect(monthRange({ year: 2026, month: 8 })).toEqual({ from: '2026-08-01', to: '2026-08-31' })
  })

  it('30 日の月を 31 日にしない', () => {
    expect(monthRange({ year: 2026, month: 9 })).toEqual({ from: '2026-09-01', to: '2026-09-30' })
  })

  it('閏年の 2 月は 29 日まで', () => {
    expect(monthRange({ year: 2028, month: 2 })).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })

  it('閏年でない 2 月は 28 日まで', () => {
    expect(monthRange({ year: 2026, month: 2 })).toEqual({ from: '2026-02-01', to: '2026-02-28' })
  })

  it('1 桁の月を 0 埋めする', () => {
    expect(monthRange({ year: 2026, month: 1 })).toEqual({ from: '2026-01-01', to: '2026-01-31' })
  })
})

describe('daysInMonth', () => {
  it('100 年単位の例外を守る（2100 年は閏年でない）', () => {
    expect(daysInMonth(2100, 2)).toBe(28)
  })

  it('400 年単位の例外を守る（2000 年は閏年）', () => {
    expect(daysInMonth(2000, 2)).toBe(29)
  })
})

describe('previousYearMonth / nextYearMonth', () => {
  it('1 月の前は前年の 12 月', () => {
    expect(previousYearMonth({ year: 2026, month: 1 })).toEqual({ year: 2025, month: 12 })
  })

  it('12 月の次は翌年の 1 月', () => {
    expect(nextYearMonth({ year: 2026, month: 12 })).toEqual({ year: 2027, month: 1 })
  })
})

describe('yearMonthOfDate', () => {
  it('日付から年月を取り出す', () => {
    expect(yearMonthOfDate('2026-09-30')).toEqual({ year: 2026, month: 9 })
  })

  it('日付でなければ null', () => {
    expect(yearMonthOfDate('2026-09')).toBeNull()
  })
})

describe('recentYearMonths', () => {
  it('新しい順に、年をまたいで並べる', () => {
    expect(recentYearMonths({ year: 2026, month: 2 }, 4).map(formatYearMonth)).toEqual([
      '2026-02',
      '2026-01',
      '2025-12',
      '2025-11',
    ])
  })
})

describe('monthTimestampRange（timestamptz の列を月で絞る）', () => {
  it('日本時間の月初から翌月初の手前まで', () => {
    expect(monthTimestampRange({ year: 2026, month: 10 })).toEqual({
      from: '2026-10-01T00:00:00+09:00',
      before: '2026-11-01T00:00:00+09:00',
    })
  })

  it('12 月は翌年 1 月の手前まで', () => {
    expect(monthTimestampRange({ year: 2026, month: 12 }).before).toBe('2027-01-01T00:00:00+09:00')
  })
})

describe('todayInJst', () => {
  it('UTC の 15:00 以降は日本時間の翌日', () => {
    expect(todayInJst(new Date('2026-10-31T15:30:00Z'))).toBe('2026-11-01')
    expect(todayInJst(new Date('2026-10-31T14:59:00Z'))).toBe('2026-10-31')
  })
})
