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

/**
 * AI からの生の抽出結果。すべて信用しない前提で unknown 寄りに受ける。
 *
 * 【読み取るのは日付と金額だけ】
 *   店舗名・税率・勘定科目は AI に推測させない。
 *   これらは誤ると経理の記録として害になる一方、人が選ぶのは一瞬で済む。
 *   「AI が埋めた値は正しい」と思い込ませないためにも、対象を絞る。
 */
export interface RawExtraction {
  date?: unknown
  amount?: unknown
  confidence?: unknown
}

/** 正規化後の抽出結果。フォームに流し込める形。 */
export interface ReceiptExtraction {
  /** 'YYYY-MM-DD'。読み取れなければ null。 */
  usedOn: string | null
  /** 税込金額（円・整数）。 */
  amount: number | null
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
  return {
    usedOn: normaliseDate(raw.date),
    amount: normaliseAmount(raw.amount),
    confidence: normaliseConfidence(raw.confidence),
  }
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
