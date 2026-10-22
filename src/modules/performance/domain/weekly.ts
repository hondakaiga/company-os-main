/**
 * 実績の週次の集計（純粋関数）。029。
 *
 * 【週の区切りは現場ごと】（利用者の指示 2026-10-23）
 *   週のはじまりの曜日はキャリアごとに違うため、現場の登録で必ず入れてもらう。
 *   明細はその現場の曜日で週に振り分ける。キャリアごと・会社ごとの集計も、
 *   各明細を自分の現場の週に入れてから足す（同じキャリアの現場は同じ曜日になる想定。
 *   違う曜日の現場が混ざると、同じキャリアに週の始まりが違う行が並ぶ）。
 *   週のはじまりが未設定の現場は集計に入れず、画面で知らせる。
 *
 * 【どの月の週か】
 *   週は「始まった日」の月に入れる（月をまたぐ週を 2 つに割らない）。
 */

import { PERFORMANCE_ITEMS, type PerformanceCounts } from './performance'
import type { Weekday } from './submission'

export type WeeklyGroupBy = 'carrier' | 'company' | 'site'

export interface WeeklyEntry {
  workDate: string
  siteId: string
  carrierId: string
  counts: PerformanceCounts
}

export interface WeeklySite {
  name: string
  carrierId: string
  weekStart: Weekday | null
}

export interface WeeklyCarrier {
  /** キャリア（例 docomo） */
  code: string
  /** 会社名 */
  name: string
}

export interface WeeklyRow {
  /** 集計の単位の名前（キャリア・会社名・「現場（キャリア／会社名）」） */
  group: string
  /** 週の初日と最終日（'YYYY-MM-DD'） */
  weekFrom: string
  weekTo: string
  counts: PerformanceCounts
  total: number
}

/** JS の getUTCDay（0=日）から曜日の文字列へ */
const JS_DAY: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** その日を含む週の初日（週のはじまりの曜日で区切る）。 */
export function weekStartOf(date: string, start: Weekday): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay()
  const startIndex = JS_DAY.indexOf(start)
  const back = (day - startIndex + 7) % 7
  return addDays(date, -back)
}

function emptyCounts(): PerformanceCounts {
  return Object.fromEntries(PERFORMANCE_ITEMS.map((item) => [item, 0])) as PerformanceCounts
}

/**
 * 週次に集計する。
 *
 * @param month 'YYYY-MM'。初日がこの月に入る週だけを返す
 * @returns rows は 集計の単位 → 週 の順。skippedSites は週のはじまりが未設定で入れなかった現場
 */
export function aggregateWeekly(input: {
  entries: readonly WeeklyEntry[]
  sites: ReadonlyMap<string, WeeklySite>
  carriers: ReadonlyMap<string, WeeklyCarrier>
  by: WeeklyGroupBy
  month: string
}): { rows: WeeklyRow[]; skippedSites: string[] } {
  const buckets = new Map<string, WeeklyRow>()
  const skipped = new Set<string>()

  for (const entry of input.entries) {
    const site = input.sites.get(entry.siteId)
    const carrier = input.carriers.get(entry.carrierId)
    if (site === undefined || carrier === undefined) continue
    if (site.weekStart === null) {
      skipped.add(site.name)
      continue
    }

    const weekFrom = weekStartOf(entry.workDate, site.weekStart)
    if (weekFrom.slice(0, 7) !== input.month) continue

    const group =
      input.by === 'carrier'
        ? carrier.code
        : input.by === 'company'
          ? carrier.name
          : `${site.name}（${carrier.code}／${carrier.name}）`

    const key = `${group}\u0000${weekFrom}`
    const row = buckets.get(key) ?? {
      group,
      weekFrom,
      weekTo: addDays(weekFrom, 6),
      counts: emptyCounts(),
      total: 0,
    }
    for (const item of PERFORMANCE_ITEMS) {
      row.counts[item] += entry.counts[item]
      row.total += entry.counts[item]
    }
    buckets.set(key, row)
  }

  const rows = [...buckets.values()].sort((a, b) =>
    a.group === b.group ? a.weekFrom.localeCompare(b.weekFrom) : a.group.localeCompare(b.group, 'ja'),
  )
  return { rows, skippedSites: [...skipped].sort((a, b) => a.localeCompare(b, 'ja')) }
}

/** 月の週次の集計に要る明細の範囲（週が月の末日から始まっても 6 日先まで読む）。 */
export function weeklyFetchRange(month: string): { from: string; to: string } {
  const from = `${month}-01`
  const next = new Date(`${from}T00:00:00Z`)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const lastDay = addDays(next.toISOString().slice(0, 10), -1)
  return { from, to: addDays(lastDay, 6) }
}

export const WEEKLY_GROUP_LABELS: Record<WeeklyGroupBy, string> = {
  carrier: 'キャリアごと',
  company: '会社ごと',
  site: '現場ごと',
}

