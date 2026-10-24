/**
 * 実績のお知らせを「1 日 1 回だけ」にするための、日本時間の 1 日の範囲（純粋関数）。
 *
 * お知らせは Supabase の pg_cron（毎時）と Vercel の Cron（22 時台）の両方から呼ばれる。
 * 同じ日に 2 回送らないよう、その日（日本時間）にもう送った記録があるかを見る。
 */

/** 'YYYY-MM-DD'（日本時間の日付）の 0 時から翌日 0 時までを、UTC の ISO 文字列で返す。 */
export function jstDayRangeIso(date: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) return null
  const [, y, m, d] = match
  const start = Date.UTC(Number(y), Number(m) - 1, Number(d)) - 9 * 60 * 60 * 1000
  if (Number.isNaN(start)) return null
  return { from: new Date(start).toISOString(), to: new Date(start + 24 * 60 * 60 * 1000).toISOString() }
}
