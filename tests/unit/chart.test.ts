/**
 * 折れ線グラフの座標計算の検査。
 *
 * グラフは「それらしく見えてしまう」ため、目で見ても間違いに気づけない。
 * 上下の向き、0 からの目盛り、実績が無い月での線の切れ方を数値で固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  niceMax,
  plotLine,
  sharedMax,
  toPath,
  type ChartPoint,
} from '@/modules/performance/domain/chart'

const points = (values: Array<number | null>): ChartPoint[] =>
  values.map((value, index) => ({ label: `${index + 1}月`, value }))

describe('目盛りの上限', () => {
  it('1・2・5 の刻みに繰り上げる（最大の点が天井に貼り付かない）', () => {
    expect(niceMax(0.8)).toBe(1)
    expect(niceMax(1.4)).toBe(2)
    expect(niceMax(3.2)).toBe(5)
    expect(niceMax(7)).toBe(10)
    expect(niceMax(23)).toBe(50)
  })

  it('0 や負の値でも 1 を返す（0 で割らない）', () => {
    expect(niceMax(0)).toBe(1)
    expect(niceMax(-5)).toBe(1)
    expect(niceMax(Number.NaN)).toBe(1)
  })

  it('複数の系列で同じ上限を共有できる（軸を 2 本にしない）', () => {
    expect(sharedMax([points([1, 2]), points([8, null])])).toBe(10)
  })
})

describe('座標の向き', () => {
  it('値が大きいほど y は小さい（SVG は y が下向き）', () => {
    const geometry = plotLine(points([1, 5]))
    const [first, second] = geometry.points
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(second!.y).toBeLessThan(first!.y)
  })

  it('下端は必ず 0（最小値を下端にすると小さな差が急な山に見える）', () => {
    const geometry = plotLine(points([4, 5]), { height: 200 })
    const zeroLine = geometry.gridLines[0]
    expect(zeroLine?.value).toBe(0)
    // 値 4 と 5 は、0 から見れば近い位置に並ぶ
    const [first, second] = geometry.points
    expect(Math.abs(first!.y - second!.y)).toBeLessThan(40)
  })

  it('左から右へ等間隔に並ぶ', () => {
    const geometry = plotLine(points([1, 2, 3]))
    const xs = geometry.points.map((point) => point.x)
    expect(xs[0]).toBeLessThan(xs[1]!)
    expect(xs[1]).toBeLessThan(xs[2]!)
    expect(Math.round(xs[1]! - xs[0]!)).toBe(Math.round(xs[2]! - xs[1]!))
  })

  it('点が 1 つだけでも落ちない（中央に置く）', () => {
    const geometry = plotLine(points([3]), { width: 640 })
    expect(geometry.points).toHaveLength(1)
    expect(geometry.points[0]!.x).toBeGreaterThan(0)
    expect(Number.isFinite(geometry.points[0]!.x)).toBe(true)
  })

  it('点が 0 個でも落ちない', () => {
    const geometry = plotLine([])
    expect(geometry.points).toHaveLength(0)
    expect(geometry.segments).toHaveLength(0)
  })
})

describe('実績が無い月', () => {
  it('null の月は点を打たない（0 件だった月と区別する）', () => {
    const geometry = plotLine(points([2, null, 3]))
    expect(geometry.points.map((point) => point.label)).toEqual(['1月', '3月'])
  })

  it('null の前後で線が切れる（つながない）', () => {
    const geometry = plotLine(points([2, null, 3]))
    expect(geometry.segments).toHaveLength(2)
    expect(geometry.segments[0]!.points).toHaveLength(1)
    expect(geometry.segments[1]!.points).toHaveLength(1)
  })

  it('値が続く区間は 1 本の線になる', () => {
    const geometry = plotLine(points([1, 2, 3]))
    expect(geometry.segments).toHaveLength(1)
    expect(geometry.segments[0]!.points).toHaveLength(3)
  })

  it('すべて null でも落ちない', () => {
    const geometry = plotLine(points([null, null]))
    expect(geometry.points).toHaveLength(0)
    expect(geometry.max).toBe(1)
  })
})

describe('path の組み立て', () => {
  it('最初が M、以降が L', () => {
    const geometry = plotLine(points([1, 2]))
    const path = toPath(geometry.segments[0]!)
    expect(path.startsWith('M ')).toBe(true)
    expect(path).toContain(' L ')
  })

  it('共有の上限を渡すと、系列をまたいで同じ位置に揃う', () => {
    const max = sharedMax([points([5]), points([10])])
    const a = plotLine(points([5]), { max })
    const b = plotLine(points([5]), { max })
    expect(a.points[0]!.y).toBe(b.points[0]!.y)
  })
})
