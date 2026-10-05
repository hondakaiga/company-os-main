/**
 * 前月比の計算（純粋関数）。
 *
 * 【月途中をそのまま比べてはいけない】
 *   10 月 5 日の時点で「10 月の生産性」と「9 月（満月）の生産性」を比べると、
 *   件数の母数が違うため必ず悪く見える。
 *   進行中の月は、前月を同じ日数で切った値と比べる。
 *   画面には比較範囲（10/1〜10/5 と 9/1〜9/5）を明記する。
 *
 * 【運用開始月は比較できない】
 *   過去の実績データは移行しないため、最初の月は前月の値が存在しない。
 *   0% と表示すると「変化がなかった」と誤読されるので null を返し、画面は '—' を出す。
 *
 * 【現在時刻をここで取らない】
 *   ドメイン層は I/O と現在時刻を持たない（ESLint が Date.now を禁止している）。
 *   「今日が何日か」は呼び出し側が引数で渡す。
 */

/** 前月比。null は「比較できない」。 */
export function monthOverMonth(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null) return null
  // 前月が 0 のときは増加率を定義できない（0 から 1 への変化は「∞%」になる）
  if (previous === 0) return null
  return Math.round(((current - previous) / previous) * 1000) / 10
}

/** 前月比の表示。符号を付け、小数第 1 位まで。 */
export function formatMonthOverMonth(value: number | null): string {
  if (value === null) return '—'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(1)}%`
}

/** 前月比の色。増加は緑、減少は赤、比較不能は無色。 */
export function monthOverMonthTone(value: number | null): 'green' | 'red' | 'none' {
  if (value === null || value === 0) return 'none'
  return value > 0 ? 'green' : 'red'
}

import { daysInMonth, type YearMonth } from '@/modules/shared/domain/month'

export type { YearMonth }

/**
 * 比較の対象期間。
 *
 * 進行中の月（today がその月の中にある）なら、前月も同じ日数で切る。
 * 終わった月なら、前月は満月で比べる。
 */
export interface ComparisonRange {
  /** 当月の集計に含める最終日（'YYYY-MM-DD'）。 */
  currentUntil: string
  /** 前月の集計に含める最終日（'YYYY-MM-DD'）。 */
  previousUntil: string
  /** 月途中かどうか（画面に注記を出すかの判断に使う）。 */
  partial: boolean
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 当月と前月を、同じ日数で切るための期間を求める。
 *
 * @param target 表示している年月
 * @param today  JST の今日（'YYYY-MM-DD'）。呼び出し側が渡す
 */
export function comparisonRange(target: YearMonth, today: string): ComparisonRange {
  const lastOfTarget = daysInMonth(target.year, target.month);

  const [todayYear, todayMonth, todayDay] = today.split('-').map((part) => Number(part))
  const isCurrentMonth =
    todayYear === target.year && todayMonth === target.month && Number.isFinite(todayDay)

  // 進行中の月なら今日まで、終わった月なら月末まで
  const cutDay = isCurrentMonth ? Math.min(todayDay as number, lastOfTarget) : lastOfTarget
  const partial = isCurrentMonth && cutDay < lastOfTarget

  const previous =
    target.month === 1
      ? { year: target.year - 1, month: 12 }
      : { year: target.year, month: target.month - 1 }

  const lastOfPrevious = daysInMonth(previous.year, previous.month)

  // 月途中のときだけ前月を同じ日数で切る。
  // 終わった月は満月どうしで比べる（9 月と 8 月を比べるのに
  // 8 月を 30 日で切ると 8/31 の実績が消える）。
  // 前月に同じ日が無い場合（3/31 の前月は 2 月）は前月の末日まで。
  const previousCut = partial ? Math.min(cutDay, lastOfPrevious) : lastOfPrevious

  return {
    currentUntil: `${target.year}-${pad(target.month)}-${pad(cutDay)}`,
    previousUntil: `${previous.year}-${pad(previous.month)}-${pad(previousCut)}`,
    partial,
  }
}

/** 画面に出す比較範囲の説明。 */
export function describeComparison(target: YearMonth, range: ComparisonRange): string {
  const previous =
    target.month === 1
      ? { year: target.year - 1, month: 12 }
      : { year: target.year, month: target.month - 1 }

  const currentDay = range.currentUntil.slice(8)
  const previousDay = range.previousUntil.slice(8)

  if (!range.partial) {
    return `${target.month}月（全体）と ${previous.month}月（全体）の比較`
  }

  return `${target.month}/1〜${target.month}/${Number(currentDay)} と ${previous.month}/1〜${previous.month}/${Number(previousDay)} の比較`
}
