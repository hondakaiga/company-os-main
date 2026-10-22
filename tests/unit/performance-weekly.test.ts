import { describe, expect, it } from 'vitest'

import { ZERO_COUNTS } from '@/modules/performance/domain/performance'
import {
  aggregateWeekly,
  weekStartOf,
  weeklyFetchRange,
  type WeeklyCarrier,
  type WeeklySite,
} from '@/modules/performance/domain/weekly'

// 2026-10-05 は月曜、10-07 は水曜
describe('weekStartOf: 現場の週のはじまりで区切る', () => {
  it('月曜はじまり', () => {
    expect(weekStartOf('2026-10-07', 'mon')).toBe('2026-10-05')
    expect(weekStartOf('2026-10-05', 'mon')).toBe('2026-10-05')
  })
  it('水曜はじまり', () => {
    expect(weekStartOf('2026-10-07', 'wed')).toBe('2026-10-07')
    expect(weekStartOf('2026-10-06', 'wed')).toBe('2026-09-30')
  })
  it('日曜はじまり', () => {
    expect(weekStartOf('2026-10-10', 'sun')).toBe('2026-10-04')
  })
})

describe('weeklyFetchRange', () => {
  it('月の初日から、末日の 6 日後まで読む', () => {
    expect(weeklyFetchRange('2026-10')).toEqual({ from: '2026-10-01', to: '2026-11-06' })
  })
})

const carriers = new Map<string, WeeklyCarrier>([
  ['c1', { code: 'docomo', name: 'A社' }],
  ['c2', { code: 'docomo', name: 'B社' }],
  ['c3', { code: 'au', name: 'A社' }],
])
const sites = new Map<string, WeeklySite>([
  ['s1', { name: '現場1', carrierId: 'c1', weekStart: 'mon' }],
  ['s2', { name: '現場2', carrierId: 'c2', weekStart: 'mon' }],
  ['s3', { name: '現場3', carrierId: 'c3', weekStart: 'wed' }],
  ['s4', { name: '未設定の現場', carrierId: 'c1', weekStart: null }],
])
const entry = (siteId: string, carrierId: string, workDate: string, mnp: number) => ({
  siteId,
  carrierId,
  workDate,
  counts: { ...ZERO_COUNTS, mnp },
})
const entries = [
  entry('s1', 'c1', '2026-10-05', 1),
  entry('s1', 'c1', '2026-10-07', 2),
  entry('s2', 'c2', '2026-10-06', 4),
  entry('s3', 'c3', '2026-10-08', 8),
  entry('s4', 'c1', '2026-10-08', 16),
  // 9/30（水）始まりの週は 9 月に入る
  entry('s3', 'c3', '2026-10-06', 32),
]

describe('aggregateWeekly', () => {
  it('キャリアごと: 会社名が違っても同じキャリアは足す', () => {
    const { rows } = aggregateWeekly({ entries, sites, carriers, by: 'carrier', month: '2026-10' })
    expect(rows.map((row) => [row.group, row.weekFrom, row.total])).toEqual([
      ['au', '2026-10-07', 8],
      ['docomo', '2026-10-05', 7],
    ])
  })

  it('会社ごと: キャリアが違っても同じ会社名は足す', () => {
    const { rows } = aggregateWeekly({ entries, sites, carriers, by: 'company', month: '2026-10' })
    expect(rows.map((row) => [row.group, row.weekFrom, row.total])).toEqual([
      ['A社', '2026-10-05', 3],
      ['A社', '2026-10-07', 8],
      ['B社', '2026-10-05', 4],
    ])
  })

  it('現場ごと: 週の終わりも出す', () => {
    const { rows } = aggregateWeekly({ entries, sites, carriers, by: 'site', month: '2026-10' })
    const first = rows.find((row) => row.group.startsWith('現場1'))
    expect(first?.weekTo).toBe('2026-10-11')
    expect(first?.counts.mnp).toBe(3)
  })

  it('週のはじまりが未設定の現場は集計に入れず、名前を返す', () => {
    const { rows, skippedSites } = aggregateWeekly({ entries, sites, carriers, by: 'carrier', month: '2026-10' })
    expect(skippedSites).toEqual(['未設定の現場'])
    expect(rows.reduce((sum, row) => sum + row.total, 0)).toBe(15)
  })

  it('前の月に始まった週は入れない', () => {
    const { rows } = aggregateWeekly({ entries, sites, carriers, by: 'site', month: '2026-09' })
    expect(rows.map((row) => [row.weekFrom, row.total])).toEqual([['2026-09-30', 32]])
  })
})
