/**
 * FormData から値を取り出すヘルパー。
 *
 * HTML のフォームはすべてを文字列として送ってくるため、
 * 「空欄 = null」「チェックなし = false」への変換を 1 箇所にまとめる。
 * ここが揃っていないと、空欄で保存したときに空文字が DB に入る。
 */

/** 文字列。空欄・空白のみは null。 */
export function text(formData: FormData, name: string): string | null {
  const value = formData.get(name)
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** 必須の文字列。空欄なら空文字を返し、検証は Zod に任せる。 */
export function requiredText(formData: FormData, name: string): string {
  return text(formData, name) ?? ''
}

/** 数値。空欄・数値化できない場合は null。 */
export function integer(formData: FormData, name: string): number | null {
  const value = text(formData, name)
  if (value === null) return null

  const normalised = value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，\s]/g, '')
  if (!/^-?\d+$/.test(normalised)) return null

  const parsed = Number(normalised)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/** チェックボックス。チェックされていれば true。 */
export function checkbox(formData: FormData, name: string): boolean {
  return formData.get(name) === 'on'
}

/**
 * 改行またはカンマ区切りの複数値。
 * メールアドレスの一覧や許可ドメインの入力に使う。
 */
export function list(formData: FormData, name: string): string[] {
  const value = formData.get(name)
  if (typeof value !== 'string') return []

  return value
    .split(/[\n,、，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/**
 * 同じ name のチェックボックスをまとめて読む。
 *
 * 【list() と間違えないこと】
 *   list() は「1 つの欄に改行で並べた文字列」を割るためのもので、
 *   formData.get は最初の 1 つしか返さない。
 *   チェックボックスの並びに list() を使うと、選んだうちの 1 つしか保存されず、
 *   しかも画面上は正しく見えるため気づきにくい（実際にこの事故が起きた）。
 */
export function checkedValues(formData: FormData, name: string): string[] {
  return formData
    .getAll(name)
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => value !== '')
}

/** 複数値を、フォームに戻すためのテキストへ変換する。 */
export function listToText(values: readonly string[]): string {
  return values.join('\n')
}
