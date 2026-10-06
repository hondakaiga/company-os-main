/**
 * 生産性の計算（純粋関数）。
 *
 * 【なぜ TypeScript で割るのか】
 *   金額は bigint の整数（円）なので、既存の divideAndRound は整数専用である。
 *   一方で生産性は 2.33 件/人日 のような小数になる。
 *   SQL 側で割ると、ビュー・CSV・画面でそれぞれ丸めが起きて値が食い違う。
 *   そのため SQL は「件数」と「稼働人日」を整数で返すだけにし、
 *   割り算と丸めはこのファイルの 1 か所だけで行う。
 *
 * 【分母の定義】
 *   稼働人日 = worked = true の「member × date」のユニーク数。
 *   1 日に 3 明細あっても 1 人日である（移植元の仕様をそのまま引き継ぐ）。
 *
 * 【分子の定義】
 *   All = MNP + 新規 ／ MNP = MNP のみ。
 *   UP・クレカ・でんき・光は件数として集計するが、分子には入れない。
 *   移植元には「MNP + 新規 + UP」で計算している画面があるが、
 *   それは実装の不整合であり仕様ではないため引き継がない。
 */

import {
  CASE_COUNT_ITEMS,
  MNP_PRODUCTIVITY_ITEMS,
  PRODUCTIVITY_ITEMS,
  type PerformanceCounts,
} from './performance'

export type ProductivityMode = 'all' | 'mnp'

export const PRODUCTIVITY_MODES = ['all', 'mnp'] as const

export const PRODUCTIVITY_MODE_LABELS: Record<ProductivityMode, string> = {
  all: 'All',
  mnp: 'MNPのみ',
}

export function isProductivityMode(value: unknown): value is ProductivityMode {
  return value === 'all' || value === 'mnp'
}

/** URL クエリの ?mode= を読む。未指定・不正な値は 'all'。 */
export function parseProductivityMode(value: string | null | undefined): ProductivityMode {
  return isProductivityMode(value) ? value : 'all'
}

/** 生産性の分子。 */
export function numerator(counts: PerformanceCounts, mode: ProductivityMode): number {
  const items = mode === 'mnp' ? MNP_PRODUCTIVITY_ITEMS : PRODUCTIVITY_ITEMS
  return items.reduce((sum, item) => sum + counts[item], 0)
}

/** 小数第 2 位で四捨五入する。丸めはこの関数だけが行う。 */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 生産性 = 分子 ÷ 稼働人日。
 *
 * 稼働人日が 0 のときは null を返す（画面は '—' を出す）。
 * 0.00 と '—' は意味が違う。
 *   0.00 … 稼働したが成果が 0 件だった
 *   '—'  … 稼働した日が 1 日も無い（計算できない）
 */
export function productivity(
  counts: PerformanceCounts,
  workedDays: number,
  mode: ProductivityMode,
): number | null {
  if (!Number.isFinite(workedDays) || workedDays <= 0) return null
  return round2(numerator(counts, mode) / workedDays)
}

/** 生産性の表示。null は '—'、それ以外は小数第 2 位まで。 */
export function formatProductivity(value: number | null): string {
  return value === null ? '—' : value.toFixed(2)
}

/**
 * 案件数 = MNP + 新規 + UP。
 *
 * 【確定した定義】
 *   移植元の全体サマリーの「案件・イベント数」も、キャリア別タブの「合計件数」も
 *   MNP + 新規 + UP である（2026-10-06 に先方へ照会して確定）。
 *   クレカ・でんき・光は含まない。明細の行数でもない。
 *
 * 【生産性の分子と混ぜない】
 *   生産性は MNP + 新規（UP を含まない）。案件数は UP を含む。
 *   1 件しか違わないので取り違えやすく、範囲は定数で分けてある。
 */
export function caseCount(counts: PerformanceCounts): number {
  return CASE_COUNT_ITEMS.reduce((sum, item) => sum + counts[item], 0)
}

/**
 * 月次の集計 1 件（ビュー v_performance_monthly_by_member の 1 行に対応）。
 * 整数しか持たない。
 */
export interface MonthlyTotals {
  workedDays: number
  submittedDays: number
  counts: PerformanceCounts
  entryCount: number
}

export const ZERO_TOTALS: MonthlyTotals = {
  workedDays: 0,
  submittedDays: 0,
  counts: { mnp: 0, new: 0, up: 0, card: 0, denki: 0, hikari: 0 },
  entryCount: 0,
}

/**
 * 複数人の月次集計を 1 つにまとめる。
 *
 * 【全体の生産性は加重平均になる】
 *   Σ件数 ÷ Σ稼働人日 であり、個人の生産性の単純平均ではない。
 *   稼働日数の多い人の影響が大きくなるのが正しい挙動である
 *   （1 日だけ出た人の 10.0 と、20 日出た人の 2.0 を同じ重みで平均してはいけない）。
 *   画面にはこの旨を注記する。
 */
export function sumTotals(rows: readonly MonthlyTotals[]): MonthlyTotals {
  return rows.reduce<MonthlyTotals>(
    (acc, row) => ({
      workedDays: acc.workedDays + row.workedDays,
      submittedDays: acc.submittedDays + row.submittedDays,
      entryCount: acc.entryCount + row.entryCount,
      counts: {
        mnp: acc.counts.mnp + row.counts.mnp,
        new: acc.counts.new + row.counts.new,
        up: acc.counts.up + row.counts.up,
        card: acc.counts.card + row.counts.card,
        denki: acc.counts.denki + row.counts.denki,
        hikari: acc.counts.hikari + row.counts.hikari,
      },
    }),
    ZERO_TOTALS,
  )
}
