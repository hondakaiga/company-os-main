/**
 * 通勤手当のうち、所得税がかからない額（非課税限度額）を出す（純粋関数）。2026-10-25 段階 1。
 *
 * 【決まり】（国税庁。表は rates.ts）
 *   - 交通機関だけ: 合理的な運賃等の額（1 か月あたり）。上限 15 万円
 *   - 自動車・自転車など: 片道距離の区分の額（2km 未満は全額課税）。
 *     令和8年4月1日以後は、一定の駐車場の料金を 5,000 円まで足せる
 *   - 併用: 運賃等の額 ＋ 距離の区分の額。上限 15 万円
 *   限度額を超えて払った分は給与として所得税がかかる。
 *
 * 【未設定の人】
 *   これまでどおり、通勤手当の全額（15 万円まで）を非課税として扱い、根拠にその旨を出す。
 */

import { COMMUTE_TOTAL_MAX, COMMUTE_VEHICLE_TABLES } from './rates'

export const COMMUTE_METHODS = ['unset', 'transit', 'vehicle', 'both'] as const
export type CommuteMethod = (typeof COMMUTE_METHODS)[number]

export const COMMUTE_METHOD_LABELS: Record<CommuteMethod, string> = {
  unset: '登録しない（通勤手当は 15 万円まで非課税として扱う）',
  transit: '電車・バスなど（定期代など）',
  vehicle: '車・バイク・自転車',
  both: '電車・バスと車などの併用',
}

export interface CommuteSetting {
  method: CommuteMethod
  /** 片道の距離（km、小数第 1 位まで）。車などを使うときだけ */
  distanceKm: number | null
  /** 1 か月あたりの合理的な運賃等の額（定期代など）。電車・バスを使うときだけ */
  transitMonthly: number
  /** 一定の駐車場の料金（1 か月あたり）。車などを使うときだけ */
  parkingMonthly: number
}

export const EMPTY_COMMUTE: CommuteSetting = {
  method: 'unset',
  distanceKm: null,
  transitMonthly: 0,
  parkingMonthly: 0,
}

export type CommuteLimit =
  | { ok: true; limit: number; note: string }
  | { ok: false; message: string }

const YEN = new Intl.NumberFormat('ja-JP')

/** 支払日に使う、車などの距離の表 */
function vehicleTable(payDate: string) {
  return [...COMMUTE_VEHICLE_TABLES].reverse().find((table) => payDate >= table.from)
}

/** 片道距離の区分の額（2km 未満は 0）。表が無い日付は null */
export function vehicleLimit(distanceKm: number, payDate: string): number | null {
  const table = vehicleTable(payDate)
  if (table === undefined) return null
  const band = table.bands.find(([lower]) => distanceKm >= lower)
  return band === undefined ? 0 : band[1]
}

/** 1 か月あたりの非課税限度額 */
export function commuteLimit(setting: CommuteSetting, payDate: string): CommuteLimit {
  if (setting.method === 'unset') {
    return { ok: true, limit: COMMUTE_TOTAL_MAX, note: '通勤の方法が未登録のため、15 万円までを非課税として扱いました' }
  }

  const transit = Math.max(0, Math.trunc(setting.transitMonthly))
  if (setting.method === 'transit') {
    const limit = Math.min(transit, COMMUTE_TOTAL_MAX)
    return { ok: true, limit, note: `電車・バスなど: 運賃等 ${YEN.format(transit)} 円（上限 15 万円）` }
  }

  if (setting.distanceKm === null || !(setting.distanceKm >= 0)) {
    return { ok: false, message: '車などで通勤する方の片道の距離が未登録です（メンバーの給与設定）。' }
  }
  const table = vehicleTable(payDate)
  const band = vehicleLimit(setting.distanceKm, payDate)
  if (table === undefined || band === null) {
    return { ok: false, message: 'この支払日の通勤手当の非課税限度額の表がありません。通勤手当は手で確かめてください。' }
  }
  // 駐車場の料金は、2km 以上で表に加算の枠がある期間だけ足せる
  const parking =
    band > 0 && table.parkingMax > 0 ? Math.min(Math.max(0, Math.trunc(setting.parkingMonthly)), table.parkingMax) : 0
  const vehicle = band + parking
  const vehicleNote =
    `車など: 片道 ${setting.distanceKm}km → ${YEN.format(band)} 円` + (parking > 0 ? ` ＋ 駐車場 ${YEN.format(parking)} 円` : '')

  if (setting.method === 'vehicle') {
    return { ok: true, limit: vehicle, note: vehicleNote }
  }
  const limit = Math.min(transit + vehicle, COMMUTE_TOTAL_MAX)
  return {
    ok: true,
    limit,
    note: `併用: 運賃等 ${YEN.format(transit)} 円 ＋ ${vehicleNote}（上限 15 万円）`,
  }
}
