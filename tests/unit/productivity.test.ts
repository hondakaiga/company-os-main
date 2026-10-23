/**
 * 生産性の計算の検査。
 *
 * ここが実績管理の中心である。分子の取り違え（移植元には MNP + 新規 + UP で
 * 計算している画面があった）と、稼働人日の数え間違い（1 日 3 明細を 3 日と数える）は
 * どちらも画面を見ただけでは気づけない。数字で固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  addCounts,
  isEmptyCounts,
  usedItems,
  type CarrierItemUsage,
  type PerformanceCounts,
} from '@/modules/performance/domain/performance'
import {
  caseCount,
  formatProductivity,
  numerator,
  parseProductivityMode,
  productivity,
  sumTotals,
  type MonthlyTotals,
} from '@/modules/performance/domain/productivity'

const counts = (partial: Partial<PerformanceCounts>): PerformanceCounts => ({
  mnp: 0,
  new: 0,
  up: 0,
  card: 0,
  denki: 0,
  hikari: 0,
  extra1: 0,
  extra2: 0,
  extra3: 0,
  extra4: 0,
  ...partial,
})

const totals = (workedDays: number, c: Partial<PerformanceCounts>): MonthlyTotals => ({
  workedDays,
  submittedDays: workedDays,
  counts: counts(c),
  entryCount: 1,
})

describe('生産性の分子', () => {
  it('All は MNP + 新規', () => {
    expect(numerator(counts({ mnp: 3, new: 2 }), 'all')).toBe(5)
  })

  it('MNP モードは MNP だけ', () => {
    expect(numerator(counts({ mnp: 3, new: 2 }), 'mnp')).toBe(3)
  })

  it('UP は分子に含めない（移植元の不整合を引き継がない）', () => {
    const withUp = counts({ mnp: 3, new: 2, up: 10 })
    expect(numerator(withUp, 'all')).toBe(5)
    expect(numerator(withUp, 'mnp')).toBe(3)
  })

  it('クレカ・でんき・光も分子に含めない', () => {
    const withOptions = counts({ mnp: 1, new: 1, card: 5, denki: 5, hikari: 5 })
    expect(numerator(withOptions, 'all')).toBe(2)
  })
})

describe('生産性', () => {
  it('同じ日に 3 明細あっても稼働人日は 1 として割る', () => {
    // 10/5 に 3 明細（MNP 2 + MNP 1 + 新規 1）。稼働人日は 1 日
    const day = addCounts(
      addCounts(counts({ mnp: 2, new: 1 }), counts({ mnp: 1, card: 1 })),
      counts({ new: 1, up: 1 }),
    )
    expect(day).toEqual(counts({ mnp: 3, new: 2, up: 1, card: 1 }))
    expect(productivity(day, 1, 'all')).toBe(5)
    expect(productivity(day, 1, 'mnp')).toBe(3)
  })

  it('小数第 2 位で四捨五入する', () => {
    // 7 ÷ 3 = 2.333... → 2.33
    expect(productivity(counts({ mnp: 7 }), 3, 'mnp')).toBe(2.33)
    // 2 ÷ 3 = 0.666... → 0.67
    expect(productivity(counts({ mnp: 2 }), 3, 'mnp')).toBe(0.67)
  })

  it('稼働人日が 0 なら null（計算できないことと 0 件を区別する）', () => {
    expect(productivity(counts({ mnp: 5 }), 0, 'all')).toBeNull()
    expect(productivity(counts({}), 0, 'all')).toBeNull()
  })

  it('稼働ありで成果 0 件なら 0（null ではない）', () => {
    expect(productivity(counts({}), 1, 'all')).toBe(0)
  })

  it('負の稼働人日は null（壊れたデータで例外を出さない）', () => {
    expect(productivity(counts({ mnp: 1 }), -1, 'all')).toBeNull()
  })

  it('表示は null なら —、それ以外は小数第 2 位まで', () => {
    expect(formatProductivity(null)).toBe('—')
    expect(formatProductivity(0)).toBe('0.00')
    expect(formatProductivity(2.3)).toBe('2.30')
    expect(formatProductivity(2.33)).toBe('2.33')
  })
})

describe('全体の生産性', () => {
  it('加重平均になる（個人の生産性の単純平均ではない）', () => {
    // 1 日だけ出て 10 件の人と、20 日出て 40 件の人
    const rows = [totals(1, { mnp: 10 }), totals(20, { mnp: 40 })]
    const all = sumTotals(rows)

    expect(all.workedDays).toBe(21)
    expect(all.counts.mnp).toBe(50)

    // 加重平均: 50 ÷ 21 = 2.38
    expect(productivity(all.counts, all.workedDays, 'mnp')).toBe(2.38)

    // 単純平均なら (10.00 + 2.00) ÷ 2 = 6.00 になってしまう
    const simpleAverage =
      ((productivity(rows[0]!.counts, rows[0]!.workedDays, 'mnp') ?? 0) +
        (productivity(rows[1]!.counts, rows[1]!.workedDays, 'mnp') ?? 0)) /
      2
    expect(simpleAverage).toBe(6)
    expect(productivity(all.counts, all.workedDays, 'mnp')).not.toBe(simpleAverage)
  })

  it('件数は項目ごとに合算される', () => {
    const all = sumTotals([
      totals(2, { mnp: 1, card: 1 }),
      totals(3, { mnp: 2, new: 1, hikari: 4 }),
    ])
    expect(all.counts).toEqual(counts({ mnp: 3, new: 1, card: 1, hikari: 4 }))
    expect(all.workedDays).toBe(5)
  })

  it('空の配列でも落ちない', () => {
    const all = sumTotals([])
    expect(all.workedDays).toBe(0)
    expect(productivity(all.counts, all.workedDays, 'all')).toBeNull()
  })
})

describe('案件数', () => {
  it('MNP + 新規 + UP の合計（移植元の定義。2026-10-06 に先方へ照会して確定）', () => {
    expect(caseCount(counts({ mnp: 1, new: 2, up: 3, card: 4, denki: 5, hikari: 6 }))).toBe(6)
  })

  it('クレカ・でんき・光は案件数に入らない', () => {
    expect(caseCount(counts({ card: 9, denki: 9, hikari: 9 }))).toBe(0)
  })

  it('生産性の分子とは別の数字になる（案件数だけが UP を含む）', () => {
    const c = counts({ mnp: 1, new: 1, up: 10 })
    expect(numerator(c, 'all')).toBe(2)
    expect(caseCount(c)).toBe(12)
  })

  it('明細の行数ではない（件数の合計である）', () => {
    // 1 明細で MNP 3 件なら、案件数は 1 ではなく 3
    expect(caseCount(counts({ mnp: 3 }))).toBe(3)
  })
})

describe('表示モード', () => {
  it('URL クエリから読む。不正な値は all に倒す', () => {
    expect(parseProductivityMode('all')).toBe('all')
    expect(parseProductivityMode('mnp')).toBe('mnp')
    expect(parseProductivityMode(null)).toBe('all')
    expect(parseProductivityMode('')).toBe('all')
    expect(parseProductivityMode('MNP')).toBe('all')
    expect(parseProductivityMode('../../etc/passwd')).toBe('all')
  })
})

describe('キャリアごとに使う項目', () => {
  const usage = (partial: Partial<CarrierItemUsage>): CarrierItemUsage => ({
    mnp: true,
    new: true,
    up: true,
    card: false,
    denki: false,
    hikari: false,
    extra1: false,
    extra2: false,
    extra3: false,
    extra4: false,
    ...partial,
  })

  it('docomo はクレカ・でんき・光を出さない', () => {
    expect(usedItems(usage({}))).toEqual(['mnp', 'new', 'up'])
  })

  it('KDDI は 6 項目すべて出す', () => {
    expect(usedItems(usage({ card: true, denki: true, hikari: true }))).toEqual([
      'mnp',
      'new',
      'up',
      'card',
      'denki',
      'hikari',
    ])
  })

  it('並び順は定義した順で安定している', () => {
    expect(usedItems(usage({ hikari: true, card: true }))).toEqual(['mnp', 'new', 'up', 'card', 'hikari'])
  })
})

describe('件数が空かどうか', () => {
  it('すべて 0 なら空（稼働したが成果なしの判定に使う）', () => {
    expect(isEmptyCounts(counts({}))).toBe(true)
  })

  it('1 つでも入っていれば空ではない', () => {
    expect(isEmptyCounts(counts({ hikari: 1 }))).toBe(false)
  })
})
