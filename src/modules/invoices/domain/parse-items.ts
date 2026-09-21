/**
 * 明細のテキスト一括入力パーサ（GAS 版から継承）。
 *
 * 形式: 品目名,数量,単価,税率
 *   - 1 行につき 1 明細
 *   - 税率は省略可（省略時 10）。軽減税率の場合のみ 8
 *   - 数量・単価はカンマなしの半角数字
 *   - 値引きは単価をマイナス
 *   - 全角数字・全角カンマ・「円」「¥」を許容して正規化する
 *
 * パース手順（要件 6-2）:
 *   1. 行を `,` または `，` で分割
 *   2. 要素が 4 つ以上かつ右端が 8 または 10 の場合、それを税率として取り出す
 *   3. 残りの右から順に 単価、数量 を取り出す
 *   4. 残り全部を結合して 品目名 とする（品目名にカンマが含まれても壊れない）
 *   5. 数値化できない場合は行番号付きのエラーを返す
 *
 * このモジュールは例外を投げず、成功／失敗を戻り値で表現する。
 * 呼び出し側は失敗時に PDF を生成してはならない。
 */

import type { InvoiceLineInput, InvoiceTaxRate } from './tax'

export interface ParseError {
  /** 1 始まりの行番号（入力テキスト内での位置）。 */
  lineNo: number
  /** 元の行テキスト。 */
  raw: string
  /** 利用者向けの日本語メッセージ。 */
  message: string
}

export type ParseItemsResult =
  | { ok: true; items: InvoiceLineInput[] }
  | { ok: false; errors: ParseError[] }

/** 税率として認識する値。これ以外の数値は税率とみなさない。 */
const RECOGNISED_TAX_RATES = new Set<number>([8, 10])

/**
 * 全角英数・全角記号を半角へ、通貨記号や桁区切りを除去する。
 * 品目名には適用しない（品目名は原文のまま保持する）。
 */
function normaliseNumeric(input: string): string {
  return input
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) // 全角数字
    .replace(/[－−‐-―]/g, '-') // 全角ハイフン・マイナス記号類
    .replace(/[．]/g, '.') // 全角ピリオド
    .replace(/[￥¥]/g, '') // ￥ ¥
    .replace(/円/g, '')
    .replace(/[,，]/g, '') // 桁区切り（この時点では区切り文字は分割済み）
    .replace(/[\s　]/g, '') // 空白・全角空白
}

function toNumber(input: string): number | null {
  const normalised = normaliseNumeric(input)
  if (normalised === '' || normalised === '-') return null
  if (!/^-?\d+(\.\d+)?$/.test(normalised)) return null

  const value = Number(normalised)
  return Number.isFinite(value) ? value : null
}

function toInteger(input: string): number | null {
  const value = toNumber(input)
  if (value === null) return null
  return Number.isInteger(value) ? value : null
}

/**
 * テキスト一括入力をパースする。
 *
 * @param text 複数行のテキスト
 */
export function parseInvoiceItems(text: string): ParseItemsResult {
  const items: InvoiceLineInput[] = []
  const errors: ParseError[] = []

  const rawLines = text.split(/\r\n|\r|\n/)

  rawLines.forEach((raw, index) => {
    const lineNo = index + 1
    if (raw.trim() === '') return // 空行は無視する

    const parts = raw.split(/[,，]/)

    if (parts.length < 3) {
      errors.push({
        lineNo,
        raw,
        message: '「品目名,数量,単価」の形式で入力してください（要素が足りません）。',
      })
      return
    }

    const remaining = [...parts]
    let taxRate: InvoiceTaxRate = 10

    // 手順 2: 要素が 4 つ以上かつ右端が 8 または 10 なら税率として取り出す
    if (remaining.length >= 4) {
      const candidate = toInteger(remaining[remaining.length - 1]!)
      if (candidate !== null && RECOGNISED_TAX_RATES.has(candidate)) {
        taxRate = candidate as InvoiceTaxRate
        remaining.pop()
      }
    }

    // 手順 3: 右から 単価、数量 を取り出す
    const unitPriceRaw = remaining.pop()
    const quantityRaw = remaining.pop()

    if (unitPriceRaw === undefined || quantityRaw === undefined) {
      errors.push({
        lineNo,
        raw,
        message: '「品目名,数量,単価」の形式で入力してください（要素が足りません）。',
      })
      return
    }

    const unitPrice = toInteger(unitPriceRaw)
    if (unitPrice === null) {
      errors.push({
        lineNo,
        raw,
        message: `単価「${unitPriceRaw.trim()}」を整数として読み取れません。`,
      })
      return
    }

    const quantity = toNumber(quantityRaw)
    if (quantity === null) {
      errors.push({
        lineNo,
        raw,
        message: `数量「${quantityRaw.trim()}」を数値として読み取れません。`,
      })
      return
    }
    if (quantity <= 0) {
      errors.push({ lineNo, raw, message: '数量は 0 より大きい値を入力してください。' })
      return
    }

    // 手順 4: 残り全部を結合して品目名とする（カンマは元の区切り文字で復元する）
    const name = remaining.join(',').trim()
    if (name === '') {
      errors.push({ lineNo, raw, message: '品目名が空です。' })
      return
    }

    items.push({ name, quantity, unitPrice, taxRate })
  })

  if (errors.length > 0) return { ok: false, errors }

  if (items.length === 0) {
    return {
      ok: false,
      errors: [{ lineNo: 1, raw: '', message: '明細が 1 行も入力されていません。' }],
    }
  }

  return { ok: true, items }
}

/** エラーを利用者向けの 1 つのメッセージにまとめる。 */
export function formatParseErrors(errors: readonly ParseError[]): string {
  return errors.map((e) => `${e.lineNo} 行目: ${e.message}`).join('\n')
}

/** 表形式の入力 1 行分。空欄は空文字。 */
export interface ItemRowInput {
  name: string
  quantity: string
  unitPrice: string
  /** '10' / '8' / '0'（対象外）。空欄は 10 とみなす。 */
  taxRate: string
}

const ROW_TAX_RATES = new Set<number>([0, 8, 10])

/**
 * 表形式で入力された明細を検証する。
 *
 * 一括入力と同じ正規化（全角数字・「円」「¥」・桁区切り）を行い、
 * エラーは表の行番号付きで返す。品目名がすべて空の行は無視する（未使用の行）。
 */
export function parseItemRows(rows: readonly ItemRowInput[]): ParseItemsResult {
  const items: InvoiceLineInput[] = []
  const errors: ParseError[] = []

  rows.forEach((row, index) => {
    const lineNo = index + 1
    const raw = [row.name, row.quantity, row.unitPrice, row.taxRate].join(',')
    const name = row.name.trim()

    // 何も入っていない行は、入力欄の余りとして無視する
    if (name === '' && row.quantity.trim() === '' && row.unitPrice.trim() === '') return

    if (name === '') {
      errors.push({ lineNo, raw, message: '品目名が空です。' })
      return
    }

    const quantity = row.quantity.trim() === '' ? 1 : toNumber(row.quantity)
    if (quantity === null || quantity <= 0) {
      errors.push({ lineNo, raw, message: `数量「${row.quantity.trim()}」は 0 より大きい数値にしてください。` })
      return
    }
    if (Math.round(quantity * 1000) / 1000 !== quantity) {
      errors.push({ lineNo, raw, message: '数量は小数第 3 位までにしてください。' })
      return
    }

    const unitPrice = toInteger(row.unitPrice)
    if (unitPrice === null) {
      errors.push({ lineNo, raw, message: `単価「${row.unitPrice.trim()}」を整数として読み取れません。` })
      return
    }

    const rate = row.taxRate.trim() === '' ? 10 : toInteger(row.taxRate)
    if (rate === null || !ROW_TAX_RATES.has(rate)) {
      errors.push({ lineNo, raw, message: '税率は 10・8・対象外 のいずれかを選んでください。' })
      return
    }

    items.push({ name, quantity, unitPrice, taxRate: rate as InvoiceTaxRate })
  })

  if (errors.length > 0) return { ok: false, errors }
  if (items.length === 0) {
    return { ok: false, errors: [{ lineNo: 1, raw: '', message: '明細が 1 行も入力されていません。' }] }
  }

  return { ok: true, items }
}
