/**
 * キャリア別・クライアント別・現場別の集計の検査。
 *
 * この画面の数字は「どの商材が動いたか」を判断する材料になる。
 * 束ね方を間違えると、別のキャリアの件数が混ざったまま気づけない。
 */

import { describe, expect, it } from 'vitest'

import {
  addCounts,
  groupBy,
  sortByTotal,
  sumCounts,
  ZERO,
  type BreakdownRow,
} from '@/modules/performance/domain/breakdown'
import type { PerformanceCounts } from '@/modules/performance/domain/performance'
import { caseCount } from '@/modules/performance/domain/productivity'

const counts = (partial: Partial<PerformanceCounts>): PerformanceCounts => ({
  ...ZERO,
  ...partial,
})

const row = (overrides: Partial<BreakdownRow> = {}): BreakdownRow => ({
  year: 2026,
  month: 10,
  carrierId: 'kddi',
  siteId: 'site-a',
  clientId: 'client-a',
  counts: counts({ mnp: 1 }),
  entryCount: 1,
  ...overrides,
})

describe('件数の足し算', () => {
  it('6 項目すべてを足す', () => {
    const result = addCounts(
      counts({ mnp: 1, new: 2, up: 3 }),
      counts({ card: 4, denki: 5, hikari: 6 }),
    )
    expect(result).toEqual(counts({ mnp: 1, new: 2, up: 3, card: 4, denki: 5, hikari: 6 }))
  })

  it('元の値を書き換えない（集計の途中で入力が壊れない）', () => {
    const a = counts({ mnp: 1 })
    addCounts(a, counts({ mnp: 5 }))
    expect(a.mnp).toBe(1)
  })

  it('0 件のときは全項目 0', () => {
    expect(sumCounts([])).toEqual(ZERO)
  })
})

describe('束ね方', () => {
  it('クライアントごとに束ねる', () => {
    const result = groupBy(
      [
        row({ clientId: 'a', counts: counts({ mnp: 2 }) }),
        row({ clientId: 'a', counts: counts({ new: 1 }) }),
        row({ clientId: 'b', counts: counts({ mnp: 5 }) }),
      ],
      (item) => item.clientId,
    )

    expect(result).toHaveLength(2)
    expect(result.find((item) => item.key === 'a')?.counts).toEqual(counts({ mnp: 2, new: 1 }))
    expect(result.find((item) => item.key === 'b')?.counts).toEqual(counts({ mnp: 5 }))
  })

  it('現場ごとに束ねる（同じデータを鍵だけ変えて使える）', () => {
    const rows = [
      row({ siteId: 'x', clientId: 'a', counts: counts({ mnp: 1 }) }),
      row({ siteId: 'x', clientId: 'b', counts: counts({ mnp: 2 }) }),
    ]
    const bySite = groupBy(rows, (item) => item.siteId)
    const byClient = groupBy(rows, (item) => item.clientId)

    expect(bySite).toHaveLength(1)
    expect(bySite[0]?.counts.mnp).toBe(3)
    expect(byClient).toHaveLength(2)
  })

  it('明細の件数も足し上げる', () => {
    const result = groupBy(
      [row({ entryCount: 2 }), row({ entryCount: 3 })],
      (item) => item.clientId,
    )
    expect(result[0]?.entryCount).toBe(5)
  })

  it("'__proto__' のような名前の鍵でも壊れない", () => {
    const result = groupBy(
      [row({ clientId: '__proto__', counts: counts({ mnp: 1 }) })],
      (item) => item.clientId,
    )
    expect(result).toHaveLength(1)
    expect(result[0]?.counts.mnp).toBe(1)
  })
})

describe('並び順', () => {
  it('件数の多い順に並ぶ', () => {
    const groups = groupBy(
      [
        row({ clientId: 'a', counts: counts({ mnp: 1 }) }),
        row({ clientId: 'b', counts: counts({ mnp: 9 }) }),
        row({ clientId: 'c', counts: counts({ mnp: 5 }) }),
      ],
      (item) => item.clientId,
    )
    const sorted = sortByTotal(groups, caseCount, (key) => key)
    expect(sorted.map((item) => item.key)).toEqual(['b', 'c', 'a'])
  })

  it('同数なら名前順（開くたびに順番が変わらない）', () => {
    const groups = groupBy(
      [
        row({ clientId: 'z', counts: counts({ mnp: 1 }) }),
        row({ clientId: 'a', counts: counts({ mnp: 1 }) }),
      ],
      (item) => item.clientId,
    )
    const sorted = sortByTotal(groups, caseCount, (key) => key)
    expect(sorted.map((item) => item.key)).toEqual(['a', 'z'])
  })

  it('案件数で並べるので、クレカ・でんき・光は順位に効かない', () => {
    const groups = groupBy(
      [
        row({ clientId: 'a', counts: counts({ mnp: 2 }) }),
        row({ clientId: 'b', counts: counts({ card: 99, denki: 99, hikari: 99 }) }),
      ],
      (item) => item.clientId,
    )
    const sorted = sortByTotal(groups, caseCount, (key) => key)
    expect(sorted[0]?.key).toBe('a')
  })
})
