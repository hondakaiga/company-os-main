/**
 * 年月の扱い（純粋関数）。
 *
 * 【なぜ独立したファイルにするか】
 *   月次集計は「画面で任意の月を見る」「毎月メールで前月分を送る」の 2 か所で使う。
 *   閏年や月末日の計算を両方に書くと、片方だけ直したときに
 *   「画面の合計とメールの合計が違う」という最悪の形で壊れる。
 *   期間の決め方はここ 1 か所に置き、両方から呼ぶ。
 *
 * 【'YYYY-MM' を対外的な表現にする】
 *   URL のクエリ（?month=2026-08）にも、画面の選択肢にも同じ文字列を使う。
 *   年と月を別々の数値で受け渡すと、片方だけ渡ってきたときの扱いが曖昧になる。
 */

/** 年月。month は 1〜12。 */
export interface YearMonth {
  year: number
  month: number
}

/** 集計期間。両端を含む（from 以上 to 以下）。 */
export interface DateRange {
  from: string
  to: string
}

/** 扱える年の範囲。これを外れる入力は受け付けない。 */
const MIN_YEAR = 2000
const MAX_YEAR = 2100

export function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
}

/** 'YYYY-MM' へ整形する。 */
export function formatYearMonth(value: YearMonth): string {
  return `${value.year}-${String(value.month).padStart(2, '0')}`
}

/**
 * 'YYYY-MM' を解釈する。解釈できなければ null。
 *
 * 【緩めに受けない】
 *   URL のクエリは誰でも書き換えられる。'2026-13' や '0000-01' を通すと
 *   空の集計が「その月は経費 0 件でした」と読めてしまい、判断を誤らせる。
 */
export function parseYearMonth(value: unknown): YearMonth | null {
  if (typeof value !== 'string') return null

  const matched = /^(\d{4})-(\d{2})$/.exec(value.trim())
  if (matched === null) return null

  const year = Number(matched[1])
  const month = Number(matched[2])

  if (year < MIN_YEAR || year > MAX_YEAR) return null
  if (month < 1 || month > 12) return null

  return { year, month }
}

/** 前月。1 月の前は前年の 12 月。 */
export function previousYearMonth(value: YearMonth): YearMonth {
  return value.month === 1
    ? { year: value.year - 1, month: 12 }
    : { year: value.year, month: value.month - 1 }
}

/** 翌月。12 月の次は翌年の 1 月。 */
export function nextYearMonth(value: YearMonth): YearMonth {
  return value.month === 12
    ? { year: value.year + 1, month: 1 }
    : { year: value.year, month: value.month + 1 }
}

/** その月の 1 日〜末日を 'YYYY-MM-DD' で返す。 */
export function monthRange(value: YearMonth): DateRange {
  const mm = String(value.month).padStart(2, '0')
  const last = String(daysInMonth(value.year, value.month)).padStart(2, '0')

  return { from: `${value.year}-${mm}-01`, to: `${value.year}-${mm}-${last}` }
}

/**
 * 'YYYY-MM-DD' から年月を取り出す。解釈できなければ null。
 * 業務日付（JST の今日）から「今月」を求めるために使う。
 */
export function yearMonthOfDate(date: unknown): YearMonth | null {
  if (typeof date !== 'string') return null

  const matched = /^(\d{4})-(\d{2})-\d{2}$/.exec(date.trim())
  if (matched === null) return null

  return parseYearMonth(`${matched[1]}-${matched[2]}`)
}

/**
 * 直近 count か月分の年月を、新しい順に返す。
 * 画面の月セレクタに並べる選択肢を作るために使う。
 */
export function recentYearMonths(latest: YearMonth, count: number): YearMonth[] {
  const result: YearMonth[] = []
  let cursor = latest

  for (let index = 0; index < count; index += 1) {
    result.push(cursor)
    cursor = previousYearMonth(cursor)
  }

  return result
}

/**
 * 月の始まりと終わりを、日本時間の日時の境目で返す（timestamptz の列を月で絞るため）。
 *
 * 【なぜ日付ではなく日時か】
 *   精算日時・受信日時のような timestamptz の列を '2026-10-31' までで絞ると、
 *   31 日の 0:00 以降が落ちる。翌月 1 日 0:00（日本時間）より前、で絞る。
 *
 * @returns from 以上・before 未満
 */
export function monthTimestampRange(value: YearMonth): { from: string; before: string } {
  const next = nextYearMonth(value)
  const start = (ym: YearMonth): string =>
    `${ym.year}-${String(ym.month).padStart(2, '0')}-01T00:00:00+09:00`
  return { from: start(value), before: start(next) }
}

/** JST の今日（'YYYY-MM-DD'）。サーバーの時刻は UTC なので、日本時間の 9:00 まで前日にならないよう直す。 */
export function todayInJst(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now)
}
