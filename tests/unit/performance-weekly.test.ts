import { describe, expect, it } from 'vitest'

import { ZERO_COUNTS } from '@/modules/performance/domain/performance'
import {
  aggregateWeekly,
  periodOf,
  periodsInMonth,
  planWeekChange,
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
  it('月の初日から、末日の 13 日後まで読む（区切りを直すと、月の末日に始まる週が最長 13 日になるため）', () => {
    expect(weeklyFetchRange('2026-10')).toEqual({ from: '2026-10-01', to: '2026-11-13' })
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

// 2026-11-03 は火曜、11-02 は月曜。基本は月曜はじまり
describe('週ごとに直した区切り（042）', () => {
  // 11/10（月）の週を、11/11（火）からにする → 前の週（11/2〜）は 11/10 までになる
  const overrides = new Map([['2026-11-09', '2026-11-11']])

  it('直した週と、その前の週の期間が変わる', () => {
    expect(periodOf('2026-11-10', 'mon', overrides)).toMatchObject({ weekOf: '2026-11-02', from: '2026-11-02', to: '2026-11-10', changed: true })
    expect(periodOf('2026-11-11', 'mon', overrides)).toMatchObject({ weekOf: '2026-11-09', from: '2026-11-11', to: '2026-11-15', changed: true })
    expect(periodOf('2026-11-16', 'mon', overrides)).toMatchObject({ from: '2026-11-16', to: '2026-11-22', changed: false })
  })

  it('月の週を並べると、隙間も重なりも無い', () => {
    const periods = periodsInMonth('2026-11', 'mon', overrides)
    expect(periods.map((p) => [p.from, p.to])).toEqual([
      ['2026-11-02', '2026-11-10'],
      ['2026-11-11', '2026-11-15'],
      ['2026-11-16', '2026-11-22'],
      ['2026-11-23', '2026-11-29'],
      ['2026-11-30', '2026-12-06'],
    ])
  })

  it('前の月の週を後ろへずらすと、その月の週として数える（初日の月に入れる）', () => {
    // 10/26（月）の週を 11/1（日）からにする
    const shifted = new Map([['2026-10-26', '2026-11-01']])
    expect(periodsInMonth('2026-11', 'mon', shifted)[0]).toMatchObject({ from: '2026-11-01', to: '2026-11-01' })
    expect(periodsInMonth('2026-10', 'mon', shifted).at(-1)).toMatchObject({ from: '2026-10-19', to: '2026-10-31' })
  })

  it('開始日・終了日を直すと、その週と次の週の初日を保存する', () => {
    expect(planWeekChange({ weekOf: '2026-11-09', from: '2026-11-11', to: '2026-11-16', overrides: new Map() })).toEqual({
      ok: true,
      rows: [
        { weekOf: '2026-11-09', start: '2026-11-11' },
        { weekOf: '2026-11-16', start: '2026-11-17' },
      ],
    })
  })

  it('前後の週が 1 日も残らない・6 日を超える・順番が逆、は断る', () => {
    const none = new Map<string, string>()
    expect(planWeekChange({ weekOf: '2026-11-09', from: '2026-11-12', to: '2026-11-11', overrides: none })).toEqual({ ok: false, error: 'start_after_end' })
    expect(planWeekChange({ weekOf: '2026-11-09', from: '2026-11-01', to: '2026-11-15', overrides: none })).toEqual({ ok: false, error: 'too_far' })
    // 前の週（11/2〜）の初日を 11/4 にしてあるとき、この週を 11/4 から始めると前の週が残らない
    expect(planWeekChange({ weekOf: '2026-11-09', from: '2026-11-04', to: '2026-11-15', overrides: new Map([['2026-11-02', '2026-11-04']]) })).toEqual({ ok: false, error: 'previous_too_short' })
    // 次の次の週（11/23〜）の初日を 11/19 にしてあるとき、この週を 11/18 まで延ばすと次の週が残らない
    expect(planWeekChange({ weekOf: '2026-11-09', from: '2026-11-09', to: '2026-11-18', overrides: new Map([['2026-11-23', '2026-11-19']]) })).toEqual({ ok: false, error: 'next_too_short' })
  })

  it('集計でも、直した区切りで週に振り分ける', () => {
    const site: WeeklySite = { name: '現場A', carrierId: 'c1', weekStart: 'mon', weekOverrides: overrides }
    const { rows } = aggregateWeekly({
      entries: [
        { workDate: '2026-11-10', siteId: 's1', carrierId: 'c1', counts: { ...ZERO_COUNTS, mnp: 1 } },
        { workDate: '2026-11-11', siteId: 's1', carrierId: 'c1', counts: { ...ZERO_COUNTS, mnp: 2 } },
      ],
      sites: new Map([['s1', site]]),
      carriers: new Map<string, WeeklyCarrier>([['c1', { code: 'docomo', name: '会社' }]]),
      by: 'site',
      month: '2026-11',
    })
    expect(rows.map((row) => [row.weekFrom, row.weekTo, row.counts.mnp])).toEqual([
      ['2026-11-02', '2026-11-10', 1],
      ['2026-11-11', '2026-11-15', 2],
    ])
  })
})
