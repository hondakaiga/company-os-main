/**
 * 消費税計算（インボイス制度対応）。
 *
 * 【絶対に守る規則】
 *   税率ごとに税抜金額を集計してから、税率ごとに 1 回だけ端数処理する。
 *   行ごとに消費税を計算して合算する方式は、インボイス制度の要件違反であり
 *   このモジュールでは実装しない。行単位の税額を返す関数を作ってはならない。
 *
 * 【会社固有情報を持たない】
 *   端数処理方法（tax_round）は必ず引数で受け取る。
 *   このファイルに会社名・組織 ID・既定値の分岐を書いてはならない。
 */

import { assertSafeAmount, calcLineAmount, divideAndRound, type RoundMode } from '@/modules/shared/domain/integer-math'

/** 端数処理方法。organization_settings.tax_round から取得する。 */
export type TaxRound = RoundMode

/** 請求書明細で使用できる税率区分。 */
export type InvoiceTaxRate = 10 | 8 | 0

/** 税率区分ごとの分母（パーセント表記のため常に 100）。 */
const PERCENT = 100

export interface InvoiceLineInput {
  /** 品目名。カンマを含んでよい。 */
  name: string
  /** 数量。小数第 3 位まで。 */
  quantity: number
  /** 単価（円・整数）。値引きはマイナスで表現する。 */
  unitPrice: number
  /** 税率。10 / 8 / 0（対象外）。省略時は 10。 */
  taxRate?: InvoiceTaxRate
}

export interface InvoiceLine extends Required<InvoiceLineInput> {
  /** 1 始まりの行番号。 */
  lineNo: number
  /** 行金額 = floor(数量 × 単価)。税抜。 */
  lineAmount: number
  /** 軽減税率対象か。PDF 上で「※」を付す判定に使う。 */
  isReducedRate: boolean
}

export interface InvoiceTotals {
  lines: InvoiceLine[]
  /** 10% 対象の税抜合計。 */
  base10: number
  /** 10% 分の消費税額（税率ごとに 1 回だけ端数処理した結果）。 */
  tax10: number
  /** 8% 対象の税抜合計。 */
  base8: number
  /** 8% 分の消費税額。 */
  tax8: number
  /** 対象外の合計。 */
  baseExempt: number
  /** 税込総額。 */
  total: number
  /** 8% 対象が存在するか。false のとき PDF の 8% 行 2 本を非表示にする。 */
  hasReducedRate: boolean
}

/** 税率が未指定の明細に適用する既定値。要件 6-2「省略時 10」。 */
export const DEFAULT_TAX_RATE: InvoiceTaxRate = 10

/**
 * 明細から請求書の金額を計算する。
 *
 * @param inputs 明細行
 * @param taxRound 端数処理方法（organization_settings.tax_round）
 */
export function calcInvoiceTotals(
  inputs: readonly InvoiceLineInput[],
  taxRound: TaxRound,
): InvoiceTotals {
  const lines: InvoiceLine[] = inputs.map((input, index) => {
    const taxRate = input.taxRate ?? DEFAULT_TAX_RATE
    const lineAmount = calcLineAmount(input.quantity, input.unitPrice)

    return {
      ...input,
      taxRate,
      lineNo: index + 1,
      lineAmount,
      isReducedRate: taxRate === 8,
    }
  })

  // 1. 税率ごとに税抜金額を集計する
  const base10 = sumBy(lines, (l) => (l.taxRate === 10 ? l.lineAmount : 0))
  const base8 = sumBy(lines, (l) => (l.taxRate === 8 ? l.lineAmount : 0))
  const baseExempt = sumBy(lines, (l) => (l.taxRate === 0 ? l.lineAmount : 0))

  // 2. 税率ごとに 1 回だけ端数処理する
  const tax10 = divideAndRound(base10 * 10, PERCENT, taxRound)
  const tax8 = divideAndRound(base8 * 8, PERCENT, taxRound)

  const total = base10 + base8 + baseExempt + tax10 + tax8

  return {
    lines,
    base10: assertSafeAmount(base10, 'base10'),
    tax10: assertSafeAmount(tax10, 'tax10'),
    base8: assertSafeAmount(base8, 'base8'),
    tax8: assertSafeAmount(tax8, 'tax8'),
    baseExempt: assertSafeAmount(baseExempt, 'baseExempt'),
    total: assertSafeAmount(total, 'total'),
    hasReducedRate: lines.some((l) => l.isReducedRate),
  }
}

function sumBy<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((acc, item) => acc + pick(item), 0)
}

/**
 * 備考欄に自動追記すべき軽減税率の注記を返す。
 * 8% 対象が存在しない場合は null。
 */
export function reducedRateNote(totals: InvoiceTotals): string | null {
  return totals.hasReducedRate ? '※は軽減税率対象' : null
}
