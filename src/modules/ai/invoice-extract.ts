/**
 * 受領請求書の読み取り（ユースケース）。
 *
 * PDF・画像 → AI → JSON → 正規化 → 受領請求書の下書き。
 * 結果は「未確認」のまま登録し、必ず人が確認する（要件 6-8）。
 */

import 'server-only'

import {
  normaliseInvoiceExtraction,
  type InvoiceExtraction,
  type RawInvoiceExtraction,
} from '@/modules/received-invoices/domain/received-invoice'

import type { AiProviderName } from './provider'
import { createProvider, parseJsonObject, prepareImage, type ExtractionConfig } from './receipt-extract'

/** これより大きい PDF は AI に渡さない（費用と時間がかかりすぎる）。人が入力する。 */
const AI_MAX_PDF_BYTES = 10 * 1024 * 1024

const SYSTEM_PROMPT = [
  'あなたは日本の請求書を読み取る補助ツールです。',
  '書類から必要な項目だけを抽出し、JSON のみを返してください。',
  '推測で埋めないでください。読み取れない項目は null にしてください。',
  '誤った値を返すことは、空欄で返すことより有害です。',
].join('\n')

const USER_PROMPT = [
  'この請求書から次の項目を読み取り、JSON だけを返してください。',
  '',
  '{',
  '  "issuer_name": "請求書を発行した会社名（請求元）。宛先の会社ではありません。読み取れなければ null",',
  '  "registration_number": "請求元の適格請求書発行事業者の登録番号（T から始まる 13 桁）。なければ null",',
  '  "invoice_number": "請求書番号。なければ null",',
  '  "amount": "税込のご請求金額の合計。数字のみ（カンマや円を含めない）。読み取れなければ null",',
  '  "issue_date": "請求日（発行日）。YYYY-MM-DD。読み取れなければ null",',
  '  "due_date": "支払期限（お支払期日・振込期限）。YYYY-MM-DD。記載がなければ null",',
  '  "confidence": "全体の読み取り確信度。0 から 1 の小数"',
  '}',
  '',
  '注意:',
  '- 宛先（御中・様が付いている側）ではなく、発行元の会社名を返してください。',
  '- 金額は小計や消費税額ではなく、税込の請求合計を返してください。',
  '- 支払期限が「月末」などの表現のみで日付が特定できない場合は null にしてください。',
  '- confidence は控えめに見積もってください。',
].join('\n')

export interface InvoiceExtractionResult {
  extraction: InvoiceExtraction
  provider: AiProviderName
  model: string
  raw: unknown
}

/**
 * 請求書（PDF・画像）から情報を読み取る。
 *
 * 【失敗しても null を返す】
 *   AI は補助。読めなくても受領請求書は「未確認」として登録され、人が入力できる。
 */
export async function extractReceivedInvoice(
  bytes: Uint8Array,
  mimeType: string,
  config: ExtractionConfig,
): Promise<InvoiceExtractionResult | null> {
  try {
    let payload: { bytes: Uint8Array; mimeType: string }

    if (mimeType === 'application/pdf') {
      if (bytes.byteLength > AI_MAX_PDF_BYTES) return null
      payload = { bytes, mimeType }
    } else if (mimeType.startsWith('image/')) {
      payload = await prepareImage(bytes)
    } else {
      return null
    }

    const provider = createProvider(config)
    const response = await provider.extractFromImage({
      imageBytes: payload.bytes,
      mimeType: payload.mimeType,
      system: SYSTEM_PROMPT,
      prompt: USER_PROMPT,
      maxTokens: 600,
    })

    const raw = parseJsonObject(response.text)
    if (raw === null) {
      console.error('[ai] 請求書の応答を JSON として解釈できませんでした', response.text.slice(0, 300))
      return null
    }

    return {
      extraction: normaliseInvoiceExtraction(raw as RawInvoiceExtraction),
      provider: config.provider,
      model: response.model,
      raw: response.raw,
    }
  } catch (cause) {
    console.error('[ai] 請求書の読み取りに失敗しました', cause)
    return null
  }
}
