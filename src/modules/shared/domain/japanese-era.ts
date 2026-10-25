/**
 * 西暦の年に和暦を添える（純粋関数）。生年月日を年の一覧から選ぶときの目安に使う。
 *
 * 改元の年は 2 つの元号にまたがるので両方を出す（例: 1989 → 「昭和64・平成元」）。
 *   明治 1868-01-25〜、大正 1912-07-30〜、昭和 1926-12-25〜、平成 1989-01-08〜、令和 2019-05-01〜
 */

const ERAS = [
  { name: '令和', start: 2019 },
  { name: '平成', start: 1989 },
  { name: '昭和', start: 1926 },
  { name: '大正', start: 1912 },
  { name: '明治', start: 1868 },
] as const

function eraYear(name: string, start: number, year: number): string {
  const n = year - start + 1
  return `${name}${n === 1 ? '元' : n}`
}

/** 1990 → 「平成2」、1989 → 「昭和64・平成元」。明治より前は空文字 */
export function japaneseEraOf(year: number): string {
  const index = ERAS.findIndex((era) => year >= era.start)
  if (index === -1) return ''
  const era = ERAS[index]!
  const previous = ERAS[index + 1]
  // 改元の年（その年の途中で元号が変わった）
  if (year === era.start && previous !== undefined) {
    return `${eraYear(previous.name, previous.start, year)}・${eraYear(era.name, era.start, year)}`
  }
  return eraYear(era.name, era.start, year)
}

/** 'YYYY-MM-DD' を年・月・日に分ける（形が違えば null） */
export function splitDate(value: string | null): { year: number; month: number; day: number } | null {
  if (value === null) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** 年・月・日がそろえば 'YYYY-MM-DD'。そろわない・無い日（2/30 など）は '' */
export function joinDate(year: number | null, month: number | null, day: number | null): string {
  if (year === null || month === null || day === null) return ''
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > last) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
