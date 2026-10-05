/**
 * CSV の組み立て（純粋関数）。
 *
 * 【なぜ共通にするか】
 *   CSV は経費の月次集計と実績の 2 か所で出す。
 *   エスケープと BOM の扱いを両方に書くと、片方だけ直したときに
 *   「経費の CSV は開けるのに実績の CSV は文字化けする」という形で壊れる。
 *
 * 【ライブラリを入れない】
 *   この程度の整形に依存を増やさない（本番依存は 9 個に抑えている）。
 */

/**
 * 1 セルを引用符で囲む。
 *
 * 【数式として解釈させない】
 *   `=`, `+`, `-`, `@` などで始まる値は、Excel や Google スプレッドシートが
 *   数式として実行してしまう（CSV インジェクション）。
 *   先頭に `'` を足して文字列として扱わせる。
 *
 * 【常に引用符で囲む】
 *   カンマ・改行・引用符を含む値だけを囲む実装にすると、
 *   「囲むかどうか」の判定を間違えたときだけ列がずれる。
 *   全部囲めば判定が要らない。
 */
export function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value)
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text

  return `"${guarded.replace(/"/g, '""')}"`
}

/** 1 行に整形する。 */
export function csvRow(values: ReadonlyArray<string | number | null | undefined>): string {
  return values.map(csvCell).join(',')
}

/**
 * 行を CSV ファイルの中身にする。
 *
 * 【BOM を付ける】
 *   付けないと Excel が UTF-8 と判断せず、日本語が化ける。
 *   CSV を「開いたら文字化けする機能」にしないための 3 バイト。
 *
 * 【改行は CRLF】
 *   Excel が期待する形。LF だけだと環境によって 1 行に見えることがある。
 */
export function toCsvFile(lines: readonly string[]): string {
  return `﻿${lines.join('\r\n')}\r\n`
}
