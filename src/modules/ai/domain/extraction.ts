/**
 * AI が抽出した領収書情報の正規化と検証（純粋関数）。
 *
 * 【AI に会計判断をさせない】
 *   AI の役割は「フォームの下書きを作ること」だけ。
 *   最終的な値は人間が確認して確定する（要件 9-1）。
 *
 * 【なぜ正規化が必要か】
 *   AI は指示しても揺れた形式で返す。日付は "2026/09/05" や "令和8年9月5日"、
 *   金額は "14,280円" や "¥14,280" になりうる。
 *   そのまま信じてフォームに入れると、人間が気づかないまま壊れた値が申請される。
 *   ここで受け入れられる形に直し、直せないものは捨てる。
 *
 * 【捨てるほうに倒す】
 *   解釈に迷う値は、無理に埋めずに空欄で返す。
 *   空欄なら人間が入力するが、誤った値が入っていると見逃される。
 */

import type { TaxRateType } from '@/modules/expenses/domain/expense'

/** AI からの生の抽出結果。すべて信用しない前提で unknown 寄りに受ける。 */
export interface RawExtraction {
  date?: unknown
  merchant?: unknown
  amount?: unknown
  tax_rate?: unknown
  category_hint?: unknown
  confidence?: unknown
}

/** 正規化後の抽出結果。フォームに流し込める形。 */
export interface ReceiptExtraction {
  /** 'YYYY-MM-DD'。読み取れなければ null。 */
  usedOn: string | null
  /** 店舗・支払先の名称。 */
  merchant: string | null
  /** 税込金額（円・整数）。 */
  amount: number | null
  taxRateType: TaxRateType | null
  /** 勘定科目の候補（AI が返した文字列）。 */
  categoryHint: string | null
  /** 0〜1。読み取れなければ 0 として扱う。 */
  confidence: number
}

/** 金額の妥当な上限。これを超える値は誤読とみなして捨てる。 */
const MAX_PLAUSIBLE_AMOUNT = 100_000_000

// ---------------------------------------------------------------------------
// 日付
// ---------------------------------------------------------------------------

const ERA_OFFSETS: Record<string, number> = {
  令和: 2018,
  平成: 1988,
}

/**
 * 日付を 'YYYY-MM-DD' に正規化する。
 *
 * 受け付ける形式:
 *   2026-09-05 / 2026/09/05 / 2026.9.5 / 2026年9月5日 / 令和8年9月5日
 */
export function normaliseDate(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const text = value
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

  if (text === '') return null

  // 和暦
  const era = /^(令和|平成)\s*(\d{1,2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/.exec(text)
  if (era) {
    const offset = ERA_OFFSETS[era[1]!]
    if (offset === undefined) return null
    return buildDate(offset + Number(era[2]), Number(era[3]), Number(era[4]))
  }

  // 西暦（区切りは - / . 年月日）
  const western = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(text)
  if (western) {
    return buildDate(Number(western[1]), Number(western[2]), Number(western[3]))
  }

  return null
}

function buildDate(year: number, month: number, day: number): string | null {
  if (year < 2000 || year > 2100) return null
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null

  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
}

// ---------------------------------------------------------------------------
// 金額
// ---------------------------------------------------------------------------

/**
 * 金額を整数（円）に正規化する。
 *
 * 【小数を切り捨てない】
 *   "14,280.5" のような値は、AI が桁を誤読した可能性がある。
 *   丸めて通すより、捨てて人間に入力させるほうが安全。
 */
export function normaliseAmount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 && value <= MAX_PLAUSIBLE_AMOUNT ? value : null
  }

  if (typeof value !== 'string') return null

  const text = value
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[，,]/g, '')
    .replace(/[￥¥]/g, '')
    .replace(/円/g, '')
    .replace(/[\s　]/g, '')

  if (!/^\d+$/.test(text)) return null

  const parsed = Number(text)
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_PLAUSIBLE_AMOUNT ? parsed : null
}

// ---------------------------------------------------------------------------
// 税率
// ---------------------------------------------------------------------------

/**
 * 税率を区分に正規化する。
 *
 * 【判断がつかなければ null】
 *   null はフォーム側で「未選択」になり、人間が選ぶ。
 *   勝手に 10% を入れると、軽減税率の取引が 10% で申請されてしまう。
 */
export function normaliseTaxRate(value: unknown): TaxRateType | null {
  if (value === null || value === undefined) return null

  if (typeof value === 'number') {
    if (value === 10) return 'rate_10'
    if (value === 8) return 'rate_8'
    if (value === 0) return 'exempt'
    return null
  }

  if (typeof value !== 'string') return null

  const text = value.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

  if (/^10\s*%?$/.test(text)) return 'rate_10'
  if (/^8\s*%?$/.test(text)) return 'rate_8'
  if (/^0\s*%?$/.test(text) || text === '対象外' || text === '非課税' || text === 'exempt') return 'exempt'
  if (text === '不明' || text === 'unknown') return 'unknown'

  return null
}

// ---------------------------------------------------------------------------
// 信頼度
// ---------------------------------------------------------------------------

/** 0〜1 に収める。読み取れなければ 0（＝要確認）。 */
export function normaliseConfidence(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return 0
  return Math.min(1, Math.max(0, parsed))
}

// ---------------------------------------------------------------------------
// 正規化のまとめ
// ---------------------------------------------------------------------------

export function normaliseExtraction(raw: RawExtraction): ReceiptExtraction {
  const merchant =
    typeof raw.merchant === 'string' && raw.merchant.trim() !== ''
      ? raw.merchant.trim().slice(0, 100)
      : null

  const categoryHint =
    typeof raw.category_hint === 'string' && raw.category_hint.trim() !== ''
      ? raw.category_hint.trim().slice(0, 50)
      : null

  return {
    usedOn: normaliseDate(raw.date),
    merchant,
    amount: normaliseAmount(raw.amount),
    taxRateType: normaliseTaxRate(raw.tax_rate),
    categoryHint,
    confidence: normaliseConfidence(raw.confidence),
  }
}

// ---------------------------------------------------------------------------
// 勘定科目の対応づけ
// ---------------------------------------------------------------------------

export interface CategoryChoice {
  id: string
  code: string
  name: string
  isActive: boolean
}

/**
 * AI が返した科目候補を、会社が定義した勘定科目に対応づける。
 *
 * 【あいまい一致をしない】
 *   「旅費」と「旅費交通費」を機械的に結びつけると、
 *   会社によっては別の科目に誤って割り当てられる。
 *   完全一致（表記ゆれの正規化のみ）で対応づけ、外れたら null を返して人間に選ばせる。
 *
 * 会社ごとに科目名が違うため、ここに科目名をハードコードしてはならない。
 */
export function matchCategory(
  hint: string | null,
  categories: readonly CategoryChoice[],
): CategoryChoice | null {
  if (hint === null) return null

  const normalised = normaliseCategoryName(hint)
  if (normalised === '') return null

  const active = categories.filter((category) => category.isActive)

  // 名前の完全一致（表記ゆれを吸収したうえで）
  const byName = active.find((category) => normaliseCategoryName(category.name) === normalised)
  if (byName) return byName

  // コードの完全一致（AI が 'travel' のような英語コードを返した場合）
  const byCode = active.find((category) => category.code.toLowerCase() === hint.trim().toLowerCase())
  if (byCode) return byCode

  return null
}

function normaliseCategoryName(name: string): string {
  return name
    .trim()
    .replace(/[\s　]/g, '')
    .replace(/[（）()]/g, '')
}

// ---------------------------------------------------------------------------
// 人間の確認が必要な項目
// ---------------------------------------------------------------------------

export interface ReviewFlags {
  /** 信頼度が閾値未満。UI で「要確認」と明示する。 */
  lowConfidence: boolean
  /** AI が読み取れなかったため人間の入力が必要な項目。 */
  missingFields: string[]
  /**
   * 金額は必ず人間が確認する。
   * AI の誤読が精算金額に直結するため、信頼度に関係なく true。
   */
  amountNeedsConfirmation: true
}

export function reviewFlags(
  extraction: ReceiptExtraction,
  confidenceThreshold: number,
): ReviewFlags {
  const missingFields: string[] = []
  if (extraction.usedOn === null) missingFields.push('使用日')
  if (extraction.amount === null) missingFields.push('金額')
  if (extraction.taxRateType === null) missingFields.push('税率')
  if (extraction.merchant === null) missingFields.push('店舗名')

  return {
    lowConfidence: extraction.confidence < confidenceThreshold,
    missingFields,
    amountNeedsConfirmation: true,
  }
}

/** 「要確認」の表示文言。何を確認すればよいかが分かるようにする。 */
export function describeReview(flags: ReviewFlags, extraction: ReceiptExtraction): string[] {
  const messages: string[] = []

  if (flags.lowConfidence) {
    messages.push(
      `読み取りの確信度が低い結果です（${Math.round(extraction.confidence * 100)}%）。` +
        'すべての項目を領収書と見比べて確認してください。',
    )
  }

  if (flags.missingFields.length > 0) {
    messages.push(`読み取れなかった項目があります: ${flags.missingFields.join(' / ')}。手で入力してください。`)
  }

  messages.push('金額は必ず領収書と照合してください。誤りがそのまま精算額になります。')

  return messages
}
