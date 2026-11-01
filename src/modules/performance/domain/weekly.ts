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
 *
 * 【週ごとに開始日・終了日を直せる】（042・ADR 0029。利用者の指示 2026-11-01）
 *   祝日などで週の区切りが週ごとに違うため、現場ごとに「基本の週」（曜日で決まる週）の初日ごとに、
 *   実際の初日を持てる（WeekOverrides: 基本の初日 → 実際の初日）。
 *   週の終わりは「次の週の実際の初日の前日」なので、週と週のあいだに隙間も重なりもできない。
 *   直していない週は基本どおり。過去の週も直せ、集計は読むたびに計算し直す。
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
  /** 週ごとに直した初日（基本の初日 'YYYY-MM-DD' → 実際の初日）。無ければ基本どおり */
  weekOverrides?: WeekOverrides
}

/** 基本の週の初日 → 実際の初日（042）。 */
export type WeekOverrides = ReadonlyMap<string, string>

/** 実際の初日は、基本の初日から前後この日数まで（DB の check と同じ） */
export const WEEK_SHIFT_LIMIT_DAYS = 6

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

/** 基本の初日が weekOf の週の、実際の初日 */
function actualStart(weekOf: string, overrides: WeekOverrides | undefined): string {
  return overrides?.get(weekOf) ?? weekOf
}

export interface WeekPeriod {
  /** 基本の週の初日（直したときの鍵） */
  weekOf: string
  /** 実際の初日と最終日 */
  from: string
  to: string
  /** 基本どおりでない（初日か終わりを直してある） */
  changed: boolean
}

/** 基本の初日が weekOf の週の、実際の期間 */
export function periodFor(weekOf: string, overrides: WeekOverrides | undefined): WeekPeriod {
  const from = actualStart(weekOf, overrides)
  const nextOf = addDays(weekOf, 7)
  const to = addDays(actualStart(nextOf, overrides), -1)
  return { weekOf, from, to, changed: from !== weekOf || to !== addDays(nextOf, -1) }
}

/**
 * その日が入る週（直した区切りを反映）。
 * 実際の初日は基本から前後 6 日までしか動かないので、前後 2 週を見れば必ず見つかる。
 */
export function periodOf(date: string, start: Weekday, overrides: WeekOverrides | undefined): WeekPeriod {
  const base = weekStartOf(date, start)
  for (const offset of [-14, -7, 0, 7, 14]) {
    const period = periodFor(addDays(base, offset), overrides)
    if (period.from <= date && date <= period.to) return period
  }
  // 区切りの順番が崩れている（ふつうは起きない。保存のときに確かめている）ときは基本の週に入れる
  return { weekOf: base, from: base, to: addDays(base, 6), changed: false }
}

/** その月に始まる週（直した区切りを反映）を、古い順に。 */
export function periodsInMonth(month: string, start: Weekday, overrides: WeekOverrides | undefined): WeekPeriod[] {
  const first = `${month}-01`
  const last = weeklyFetchRange(month).to
  const periods: WeekPeriod[] = []
  // 初日が前後 6 日動いても取りこぼさないよう、月の初日の 2 週前から、末日の後まで見る
  for (let weekOf = addDays(weekStartOf(first, start), -14); weekOf <= last; weekOf = addDays(weekOf, 7)) {
    const period = periodFor(weekOf, overrides)
    if (period.from.slice(0, 7) === month && period.from <= period.to) periods.push(period)
  }
  return periods
}

export type WeekChangeError =
  | 'invalid_date'
  | 'start_after_end'
  | 'too_far'
  | 'previous_too_short'
  | 'next_too_short'

/**
 * 1 つの週の初日・最終日を直したときに保存する行（042）。
 *
 * 初日はその週の実際の初日、最終日の翌日は次の週の実際の初日として持つ。
 * 前の週・次の週が 1 日以上残ること、基本から前後 6 日の内であることを確かめる。
 */
export function planWeekChange(input: {
  weekOf: string
  from: string
  to: string
  overrides: WeekOverrides | undefined
}): { ok: true; rows: Array<{ weekOf: string; start: string }> } | { ok: false; error: WeekChangeError } {
  const datePattern = /^\d{4}-\d{2}-\d{2}$/
  if (![input.weekOf, input.from, input.to].every((value) => datePattern.test(value))) return { ok: false, error: 'invalid_date' }
  if (input.from > input.to) return { ok: false, error: 'start_after_end' }

  const nextOf = addDays(input.weekOf, 7)
  const nextStart = addDays(input.to, 1)
  const within = (base: string, value: string): boolean =>
    value >= addDays(base, -WEEK_SHIFT_LIMIT_DAYS) && value <= addDays(base, WEEK_SHIFT_LIMIT_DAYS)
  if (!within(input.weekOf, input.from) || !within(nextOf, nextStart)) return { ok: false, error: 'too_far' }

  // 前の週（初日はそのまま）が 1 日以上残るか。次の週（終わりはそのまま）が 1 日以上残るか
  const previousStart = actualStart(addDays(input.weekOf, -7), input.overrides)
  if (input.from <= previousStart) return { ok: false, error: 'previous_too_short' }
  const afterNextStart = actualStart(addDays(input.weekOf, 14), input.overrides)
  if (nextStart >= afterNextStart) return { ok: false, error: 'next_too_short' }

  return {
    ok: true,
    rows: [
      { weekOf: input.weekOf, start: input.from },
      { weekOf: nextOf, start: nextStart },
    ],
  }
}

export const WEEK_CHANGE_MESSAGES: Record<WeekChangeError, string> = {
  invalid_date: '日付を正しく入れてください。',
  start_after_end: '開始日は終了日より前にしてください。',
  too_far: `開始日・終了日は、基本の週から前後 ${WEEK_SHIFT_LIMIT_DAYS} 日までにしてください（それより大きく変えるときは、実績のマスタで「週のはじまり」の曜日を変えます）。`,
  previous_too_short: '前の週が 1 日も残りません。開始日を遅くしてください。',
  next_too_short: '次の週が 1 日も残りません。終了日を早くしてください。',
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

    const period = periodOf(entry.workDate, site.weekStart, site.weekOverrides)
    const weekFrom = period.from
    if (weekFrom.slice(0, 7) !== input.month) continue

    const group =
      input.by === 'carrier'
        ? carrier.code
        : input.by === 'company'
          ? carrier.name
          : `${site.name}（${carrier.code}／${carrier.name}）`

    // 同じ集計の単位でも、現場ごとに週の区切りが違えば別の行にする（初日と最終日で分ける）
    const key = `${group}\u0000${weekFrom}\u0000${period.to}`
    const row = buckets.get(key) ?? {
      group,
      weekFrom,
      weekTo: period.to,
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

/**
 * 月の週次の集計に要る明細の範囲。
 * 月の末日に始まる週は、区切りを直すと最長 13 日まで延びる（基本の 7 日＋次の週の初日を 6 日遅らせた分）。
 */
export function weeklyFetchRange(month: string): { from: string; to: string } {
  const from = `${month}-01`
  const next = new Date(`${from}T00:00:00Z`)
  next.setUTCMonth(next.getUTCMonth() + 1)
  const lastDay = addDays(next.toISOString().slice(0, 10), -1)
  return { from, to: addDays(lastDay, 7 + WEEK_SHIFT_LIMIT_DAYS) }
}

/** 区切りを読む範囲（その月に始まりうる週の、基本の初日の範囲）。 */
export function weekOverrideRange(month: string): { from: string; to: string } {
  const range = weeklyFetchRange(month)
  return { from: addDays(range.from, -21), to: addDays(range.to, 14) }
}

export const WEEKLY_GROUP_LABELS: Record<WeeklyGroupBy, string> = {
  carrier: 'キャリアごと',
  company: '会社ごと',
  site: '現場ごと',
}

