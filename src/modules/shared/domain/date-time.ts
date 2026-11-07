/**
 * 日時の表示（日本時間・分まで。秒は出さない）。
 *
 * 2026-11-06 利用者の指示「実績報告にも提出時間をつけてください。どちらとも秒入らず分まででいいです」。
 * 交通費（経費）の申請日時は invoices/domain の formatJstDateTime（分まで）で出している。
 * 実績の提出時刻はここで出す。
 */

function jstParts(iso: string): Record<string, string> | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const out: Record<string, string> = {}
  for (const part of parts) out[part.type] = part.value
  // 0 時を 24 と出す環境があるため、そろえる
  if (out.hour === '24') out.hour = '00'
  return out
}

/** 2026-11-06T12:03:45Z → 2026/11/06 21:03 */
export function formatJstMinute(iso: string | null): string {
  if (iso === null) return '—'
  const p = jstParts(iso)
  if (p === null) return '—'
  return `${p.year}/${p.month}/${p.day} ${p.hour}:${p.minute}`
}

/** 2026-11-06T12:03:45Z → 11/06 21:03（一覧で使う。年は月の切り替えで分かるため省く） */
export function formatJstShortMinute(iso: string | null): string {
  if (iso === null) return '—'
  const p = jstParts(iso)
  if (p === null) return '—'
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`
}

/** 2026-11-06T12:03:45Z → 21:03（その日の一覧で使う） */
export function formatJstTime(iso: string | null): string {
  if (iso === null) return '—'
  const p = jstParts(iso)
  if (p === null) return '—'
  return `${p.hour}:${p.minute}`
}

/** 2026-11-06T15:05:00Z → 2026-11-07（日本時間の日付。遅れて提出したかを見るのに使う） */
export function jstDateOf(iso: string): string | null {
  const p = jstParts(iso)
  if (p === null) return null
  return `${p.year}-${p.month}-${p.day}`
}
