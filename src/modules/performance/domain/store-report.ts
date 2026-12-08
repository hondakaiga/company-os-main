/**
 * 店舗の実績（店舗の日報。052・ADR 0039）。純粋関数だけ。
 *
 * 【利用者の指示 2026-12-08】
 *   個人の実績とは別に、店舗の実績を誰でも入れられるようにし、集計で店舗ごとに見えるようにする。
 *   項目は個人と同じ。同じ店舗・同じ日は上書き。店舗の集計は店舗の実績の数字だけで出す。
 *
 * 【会社固有の値は持たない】項目の名前・使う項目は事業とキャリアのマスタから受け取る。
 */

import {
  PERFORMANCE_ITEMS,
  ZERO_COUNTS,
  type CarrierItemUsage,
  type ItemSettings,
  type PerformanceCounts,
  type PerformanceItem,
} from './performance'

/** 店舗の 1 日の 1 項目の上限（個人の 999 より大きい。DB の check と同じ） */
export const STORE_COUNT_MAX = 99999
/** メモの上限（DB の check と同じ） */
export const STORE_NOTE_MAX = 500

/** その店舗（キャリア）で入れる項目。事業で使う項目のうち、キャリアで使うもの（並びは事業の順）。 */
export function storeItems(itemSet: ItemSettings, usage: CarrierItemUsage): PerformanceItem[] {
  return itemSet.visible.filter((item) => usage[item])
}

export type StoreCountsResult =
  | { ok: true; counts: PerformanceCounts }
  | { ok: false; item: PerformanceItem; message: string }

/**
 * 入力欄の文字を件数にする。空欄は 0。入れる項目以外は 0 にする（DB でも弾く）。
 * 全角数字は半角にそろえる。
 */
export function parseStoreCounts(
  raw: Readonly<Partial<Record<PerformanceItem, string | null>>>,
  items: readonly PerformanceItem[],
): StoreCountsResult {
  const counts: PerformanceCounts = { ...ZERO_COUNTS }
  for (const item of items) {
    const text = (raw[item] ?? '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).trim()
    if (text === '') continue
    if (!/^\d+$/.test(text)) return { ok: false, item, message: '0 以上の整数で入れてください' }
    const value = Number(text)
    if (value > STORE_COUNT_MAX) return { ok: false, item, message: `${STORE_COUNT_MAX} 以下で入れてください` }
    counts[item] = value
  }
  return { ok: true, counts }
}

export interface StoreTotal {
  siteId: string
  /** 店舗の実績を入れた日数 */
  days: number
  counts: PerformanceCounts
}

/** 店舗ごとに件数を足す（期間の絞り込みは呼ぶ側）。入れた日が無い店舗は返さない。 */
export function sumByStore(
  reports: readonly { siteId: string; workDate: string; counts: PerformanceCounts }[],
): Map<string, StoreTotal> {
  const totals = new Map<string, StoreTotal>()
  for (const report of reports) {
    const total = totals.get(report.siteId) ?? { siteId: report.siteId, days: 0, counts: { ...ZERO_COUNTS } }
    total.days += 1
    for (const item of PERFORMANCE_ITEMS) total.counts[item] += report.counts[item]
    totals.set(report.siteId, total)
  }
  return totals
}

/** 店舗の合計を 1 つにまとめる（表の最後の「合計」の行）。 */
export function grandTotal(totals: Iterable<StoreTotal>): StoreTotal {
  const sum: StoreTotal = { siteId: '', days: 0, counts: { ...ZERO_COUNTS } }
  for (const total of totals) {
    sum.days += total.days
    for (const item of PERFORMANCE_ITEMS) sum.counts[item] += total.counts[item]
  }
  return sum
}
