/**
 * 請求書・明細の番号の見せ方（034）。
 *
 * 番号は承認者が送信・予約するとき（明細は送るとき）に付く。作りかけには番号が無いので、
 * 画面・PDF の下見ではその旨を出す。送るものには必ず番号がある（DB の CHECK で保証）。
 */

/** 一覧などで番号の代わりに出す短い言葉 */
export const UNNUMBERED_SHORT = '番号なし（作りかけ）'

/** 番号、無ければ「番号なし（作りかけ）」 */
export function numberOrDraft(value: string | null): string {
  return value ?? UNNUMBERED_SHORT
}

/** PDF の下見に出す番号（作りかけは、いつ付くかを書く） */
export function previewNumber(value: string | null, kind: 'invoice' | 'payslip'): string {
  if (value !== null) return value
  return kind === 'invoice' ? '（承認して送るときに付きます）' : '（送るときに付きます）'
}
