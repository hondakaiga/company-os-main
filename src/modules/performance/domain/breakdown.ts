/**
 * キャリア別・クライアント別・現場別の集計（純粋関数）。
 *
 * 【1 組のデータから 3 つの表を作る】
 *   DB が返すのは「月 × キャリア × 現場 × クライアント」の粒度。
 *   キャリアで絞ってから、クライアントで束ねる／現場で束ねる／月で束ねる。
 *   束ね方だけが違うので、同じ関数を鍵を変えて使う。
 *
 * 【生産性（割り算）は出さない】
 *   稼働人日は「人 × 日」で数える。1 日に 2 キャリアで稼働した人を
 *   キャリアごとに 1 人日と数えると、足した人日が実際の稼働日数を超える。
 *   キャリア別に意味のある分母が決まっていないため、件数だけを出す。
 *   （移植元の数字と突き合わせて分母が確定したら、ここに足す）
 */

import { PERFORMANCE_ITEMS, type PerformanceCounts } from './performance'

/** 集計の入力 1 行（repository の MonthlyBreakdown に対応）。 */
export interface BreakdownRow {
  year: number
  month: number
  carrierId: string
  siteId: string
  clientId: string
  counts: PerformanceCounts
  entryCount: number
}

export const ZERO: PerformanceCounts = {
  mnp: 0,
  new: 0,
  up: 0,
  card: 0,
  denki: 0,
  hikari: 0,
}

export function addCounts(a: PerformanceCounts, b: PerformanceCounts): PerformanceCounts {
  const result = { ...ZERO }
  for (const item of PERFORMANCE_ITEMS) result[item] = a[item] + b[item]
  return result
}

export function sumCounts(rows: ReadonlyArray<{ counts: PerformanceCounts }>): PerformanceCounts {
  return rows.reduce<PerformanceCounts>((acc, row) => addCounts(acc, row.counts), { ...ZERO })
}

/** 束ねた結果の 1 行。 */
export interface GroupedTotals {
  key: string
  counts: PerformanceCounts
  entryCount: number
}

/**
 * 鍵ごとに束ねる。
 *
 * 【Map を使う理由】
 *   鍵は UUID だが、素のオブジェクトを使うと '__proto__' のような
 *   値が来たときに壊れる。集計の器は常に Map にする。
 */
export function groupBy(
  rows: readonly BreakdownRow[],
  keyOf: (row: BreakdownRow) => string,
): GroupedTotals[] {
  const result = new Map<string, GroupedTotals>()

  for (const row of rows) {
    const key = keyOf(row)
    const current = result.get(key) ?? { key, counts: { ...ZERO }, entryCount: 0 }
    result.set(key, {
      key,
      counts: addCounts(current.counts, row.counts),
      entryCount: current.entryCount + row.entryCount,
    })
  }

  return [...result.values()]
}

/**
 * 件数の多い順に並べる。同数なら表示名の順。
 *
 * 【同数の並びを決めておく】
 *   決めないと、同じ月を 2 回開いたときに行の順番が入れ替わって見え、
 *   「数字が変わったのでは」と疑わせる。
 */
export function sortByTotal(
  rows: readonly GroupedTotals[],
  total: (counts: PerformanceCounts) => number,
  nameOf: (key: string) => string,
): GroupedTotals[] {
  return [...rows].sort((a, b) => {
    const diff = total(b.counts) - total(a.counts)
    if (diff !== 0) return diff
    return nameOf(a.key).localeCompare(nameOf(b.key), 'ja')
  })
}
