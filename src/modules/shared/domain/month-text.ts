/**
 * 前回の請求書を写して次の月の分を作るときに、件名・品目名の「9月分」を「10月分」に進める（純粋関数）。
 *
 * 2026-10-25 利用者の指示「二回目以降の作成は前月を自動入力して、そこから手動編集できるのが理想」。
 * 件名に月が書いてある請求書が多いため、写したままだと前の月の件名で出してしまう誤りが起きやすい。
 *
 * 【進めるもの】 「N月」（1〜12。数字は全角でもよい）。12 月から 1 月に回るときは、同じ文の「YYYY年」も 1 年進める。
 * 【進めないもの】 「N月日」のような日付の一部に見えるもの（例: 9月30日）は、月だけ進めると日付が壊れるので触らない。
 *   N か月・Nヶ月（期間）も触らない。
 */

const MONTH = /(?<![0-9０-９])([0-9０-９]{1,2})月(?![0-9０-９]+日)/g
const YEAR = /(?<![0-9０-９])([0-9０-９]{4})年/g

function toHalf(value: string): number {
  return Number(value.replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)))
}

/** 文中の「N月」を months だけ進める。年をまたいだら「YYYY年」も進める。 */
export function shiftMonthsInText(text: string, months = 1): string {
  let wrapped = 0
  const shifted = text.replace(MONTH, (whole, raw: string) => {
    const month = toHalf(raw)
    if (month < 1 || month > 12) return whole
    const index = month - 1 + months
    const next = (((index % 12) + 12) % 12) + 1
    wrapped = Math.max(wrapped, Math.floor(index / 12))
    return `${next}月`
  })
  if (wrapped === 0) return shifted
  return shifted.replace(YEAR, (_whole, raw: string) => `${toHalf(raw) + wrapped}年`)
}
