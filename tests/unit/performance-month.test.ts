/**
 * 前月比の検査。
 *
 * 月途中に満月の前月と比べると必ず悪く見える。ここを間違えると
 * 「月初はいつも業績が落ちている」という誤った読み方を生む。
 * 運用開始月は過去データが無いため比較できないことも固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  comparisonRange,
  describeComparison,
  formatMonthOverMonth,
  monthOverMonth,
  monthOverMonthTone,
} from '@/modules/performance/domain/month-over-month'

describe('前月比の計算', () => {
  it('増加', () => {
    expect(monthOverMonth(2.5, 2.0)).toBe(25)
  })

  it('減少', () => {
    expect(monthOverMonth(1.5, 2.0)).toBe(-25)
  })

  it('変化なし', () => {
    expect(monthOverMonth(2.0, 2.0)).toBe(0)
  })

  it('小数第 1 位で丸める', () => {
    // (2.33 - 2.00) / 2.00 = 16.5%
    expect(monthOverMonth(2.33, 2.0)).toBe(16.5)
  })

  it('運用開始月は比較できない（過去データを移行しないため）', () => {
    expect(monthOverMonth(2.5, null)).toBeNull()
  })

  it('当月が計算できない（稼働 0 日）なら比較できない', () => {
    expect(monthOverMonth(null, 2.0)).toBeNull()
  })

  it('前月が 0 なら比較できない（増加率が定義できない）', () => {
    expect(monthOverMonth(2.0, 0)).toBeNull()
  })

  it('表示は符号付き。比較できないときは —', () => {
    expect(formatMonthOverMonth(25)).toBe('+25.0%')
    expect(formatMonthOverMonth(-25)).toBe('-25.0%')
    expect(formatMonthOverMonth(0)).toBe('0.0%')
    expect(formatMonthOverMonth(null)).toBe('—')
  })

  it('色は増加が緑、減少が赤、変化なしと比較不能は無色', () => {
    expect(monthOverMonthTone(25)).toBe('green')
    expect(monthOverMonthTone(-25)).toBe('red')
    expect(monthOverMonthTone(0)).toBe('none')
    expect(monthOverMonthTone(null)).toBe('none')
  })
})

describe('比較する期間', () => {
  it('進行中の月は、前月を同じ日数で切る', () => {
    const range = comparisonRange({ year: 2026, month: 10 }, '2026-10-05')
    expect(range.currentUntil).toBe('2026-10-05')
    expect(range.previousUntil).toBe('2026-09-05')
    expect(range.partial).toBe(true)
  })

  it('終わった月は満月どうしで比べる', () => {
    const range = comparisonRange({ year: 2026, month: 9 }, '2026-10-05')
    expect(range.currentUntil).toBe('2026-09-30')
    expect(range.previousUntil).toBe('2026-08-31')
    expect(range.partial).toBe(false)
  })

  it('月末日に見たときは満月扱いになる', () => {
    const range = comparisonRange({ year: 2026, month: 10 }, '2026-10-31')
    expect(range.currentUntil).toBe('2026-10-31')
    expect(range.partial).toBe(false)
  })

  it('前月に同じ日が無い場合は前月の末日まで（3/31 の前月は 2/28）', () => {
    const range = comparisonRange({ year: 2026, month: 3 }, '2026-03-31')
    expect(range.currentUntil).toBe('2026-03-31')
    expect(range.previousUntil).toBe('2026-02-28')
  })

  it('1 月の前月は前年の 12 月', () => {
    const range = comparisonRange({ year: 2026, month: 1 }, '2026-01-10')
    expect(range.currentUntil).toBe('2026-01-10')
    expect(range.previousUntil).toBe('2025-12-10')
  })

  it('未来の月を見ても壊れない', () => {
    const range = comparisonRange({ year: 2027, month: 3 }, '2026-10-05')
    expect(range.currentUntil).toBe('2027-03-31')
    expect(range.partial).toBe(false)
  })
})

describe('比較範囲の説明', () => {
  it('月途中は日付の範囲を明記する', () => {
    const target = { year: 2026, month: 10 }
    const range = comparisonRange(target, '2026-10-05')
    expect(describeComparison(target, range)).toBe('10/1〜10/5 と 9/1〜9/5 の比較')
  })

  it('終わった月は全体どうしの比較と書く', () => {
    const target = { year: 2026, month: 9 }
    const range = comparisonRange(target, '2026-10-05')
    expect(describeComparison(target, range)).toBe('9月（全体）と 8月（全体）の比較')
  })

  it('1 月は前年 12 月と比較していることが分かる', () => {
    const target = { year: 2026, month: 1 }
    const range = comparisonRange(target, '2026-01-10')
    expect(describeComparison(target, range)).toBe('1/1〜1/10 と 12/1〜12/10 の比較')
  })
})
