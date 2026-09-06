import { describe, expect, it } from 'vitest'

import {
  calcDueDate,
  daysInMonth,
  formatPlainDate,
  isLeapYear,
  parsePlainDate,
  STANDARD_PAYMENT_TERMS,
  type PaymentTermRule,
} from '@/modules/invoices/domain/due-date'

const issueDate = { year: 2026, month: 8, day: 27 }

function due(rule: PaymentTermRule | null): string {
  return formatPlainDate(calcDueDate(issueDate, rule))
}

describe('calcDueDate: 要件 6-4 の表と一致すること', () => {
  it('月末締翌月末 → 2026-09-30', () => {
    expect(due({ type: 'month_end', offset_months: 1 })).toBe('2026-09-30')
  })

  it('月末締翌々月末 → 2026-10-31', () => {
    expect(due({ type: 'month_end', offset_months: 2 })).toBe('2026-10-31')
  })

  it('翌月10日 → 2026-09-10', () => {
    expect(due({ type: 'day_of_month', offset_months: 1, day: 10 })).toBe('2026-09-10')
  })

  it('翌月20日 → 2026-09-20', () => {
    expect(due({ type: 'day_of_month', offset_months: 1, day: 20 })).toBe('2026-09-20')
  })

  it('30日後 → 2026-09-26', () => {
    expect(due({ type: 'days_after', days: 30 })).toBe('2026-09-26')
  })

  it('未設定 → 翌月末', () => {
    expect(due(null)).toBe('2026-09-30')
    expect(formatPlainDate(calcDueDate(issueDate))).toBe('2026-09-30')
  })
})

describe('calcDueDate: 標準の支払サイト定義が要件の表を再現する', () => {
  const expected: Record<string, string> = {
    month_end_next_month: '2026-09-30',
    month_end_2months: '2026-10-31',
    next_month_10: '2026-09-10',
    next_month_20: '2026-09-20',
    days_after_30: '2026-09-26',
  }

  for (const term of STANDARD_PAYMENT_TERMS) {
    it(`${term.label}`, () => {
      expect(formatPlainDate(calcDueDate(issueDate, term.rule))).toBe(expected[term.code])
    })
  }
})

describe('calcDueDate: 境界条件', () => {
  it('年をまたぐ', () => {
    expect(formatPlainDate(calcDueDate({ year: 2026, month: 12, day: 15 }, { type: 'month_end', offset_months: 1 })))
      .toBe('2027-01-31')
    expect(formatPlainDate(calcDueDate({ year: 2026, month: 11, day: 20 }, { type: 'month_end', offset_months: 2 })))
      .toBe('2027-01-31')
  })

  it('うるう年の 2 月末を正しく求める', () => {
    expect(formatPlainDate(calcDueDate({ year: 2028, month: 1, day: 10 }, { type: 'month_end', offset_months: 1 })))
      .toBe('2028-02-29')
    expect(formatPlainDate(calcDueDate({ year: 2027, month: 1, day: 10 }, { type: 'month_end', offset_months: 1 })))
      .toBe('2027-02-28')
  })

  it('存在しない日は月末に丸める', () => {
    expect(formatPlainDate(calcDueDate({ year: 2027, month: 1, day: 5 }, { type: 'day_of_month', offset_months: 1, day: 31 })))
      .toBe('2027-02-28')
  })

  it('日数加算が月末・年末をまたぐ', () => {
    expect(formatPlainDate(calcDueDate({ year: 2026, month: 12, day: 20 }, { type: 'days_after', days: 30 })))
      .toBe('2027-01-19')
    expect(formatPlainDate(calcDueDate({ year: 2028, month: 2, day: 1 }, { type: 'days_after', days: 30 })))
      .toBe('2028-03-02') // うるう年
  })

  it('0 日後は請求日と同じ', () => {
    expect(due({ type: 'days_after', days: 0 })).toBe('2026-08-27')
  })

  it('未知のルールはフォールバックする', () => {
    const unknown = { type: 'unsupported_future_rule' } as unknown as PaymentTermRule
    expect(due(unknown)).toBe('2026-09-30')
  })
})

describe('日付ユーティリティ', () => {
  it('うるう年を判定する', () => {
    expect(isLeapYear(2028)).toBe(true)
    expect(isLeapYear(2027)).toBe(false)
    expect(isLeapYear(2000)).toBe(true)
    expect(isLeapYear(1900)).toBe(false)
  })

  it('月の日数を返す', () => {
    expect(daysInMonth(2026, 1)).toBe(31)
    expect(daysInMonth(2026, 2)).toBe(28)
    expect(daysInMonth(2028, 2)).toBe(29)
    expect(daysInMonth(2026, 4)).toBe(30)
  })

  it('文字列と相互変換できる', () => {
    expect(parsePlainDate('2026-08-27')).toEqual(issueDate)
    expect(formatPlainDate({ year: 2026, month: 1, day: 5 })).toBe('2026-01-05')
  })

  it('不正な日付文字列を拒否する', () => {
    expect(parsePlainDate('2026-13-01')).toBeNull()
    expect(parsePlainDate('2026-02-30')).toBeNull()
    expect(parsePlainDate('2026/08/27')).toBeNull()
    expect(parsePlainDate('')).toBeNull()
  })
})
