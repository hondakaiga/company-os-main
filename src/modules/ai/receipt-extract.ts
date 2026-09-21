/**
 * 領収書の読み取り（ユースケース）。
 *
 * 画像 → AI → JSON → 正規化 → フォームの下書き、という流れをここにまとめる。
 * 呼び出し側はプロバイダの違いを知らない。
 */

import 'server-only'

import sharp from 'sharp'

import { createAnthropicProvider } from './anthropic'
import {
  matchCategory,
  normaliseExtraction,
  reviewFlags,
  type CategoryChoice,
  type RawExtraction,
  type ReceiptExtraction,
  type ReviewFlags,
} from './domain/extraction'
import { createOpenAiProvider } from './openai'
import { isAiProviderName, type AiProvider, type AiProviderName } from './provider'

/**
 * AI に渡す画像の最大辺。
 *
 * 【原本ではなく縮小版を渡す】
 *   原本は 25MB になりうる。そのまま送ると遅く、費用も高い。
 *   文字が読める範囲まで縮小して渡す。原本は一切変更しない。
 */
const AI_IMAGE_MAX_SIDE = 1600

const SYSTEM_PROMPT = [
  'あなたは日本の領収書・レシートを読み取る補助ツールです。',
  '画像から必要な項目だけを抽出し、JSON のみを返してください。',
  '推測で埋めないでください。読み取れない項目は null にしてください。',
  '誤った値を返すことは、空欄で返すことより有害です。',
].join('\n')

const USER_PROMPT = [
  'この領収書から次の項目を読み取り、JSON だけを返してください。',
  '',
  '{',
  '  "date": "YYYY-MM-DD 形式の日付。読み取れなければ null",',
  '  "merchant": "店舗名・支払先。読み取れなければ null",',
  '  "amount": "税込の合計金額。数字のみ（カンマや円を含めない）。読み取れなければ null",',
  '  "tax_rate": "主たる税率。10 / 8 / 0 のいずれか。判断できなければ null",',
  '  "category_hint": "勘定科目の候補（例: 旅費交通費）。判断できなければ null",',
  '  "confidence": "全体の読み取り確信度。0 から 1 の小数"',
  '}',
  '',
  '注意:',
  '- 合計金額を返してください。小計や税額ではありません。',
  '- 複数の税率が混在する場合は、金額が大きいほうの税率を返してください。',
  '- 手書きや不鮮明で判断できない項目は、必ず null にしてください。',
  '- confidence は控えめに見積もってください。',
].join('\n')

export interface ExtractionResult {
  extraction: ReceiptExtraction
  /** 会社の勘定科目に対応づけられた候補。対応づかなければ null。 */
  matchedCategory: CategoryChoice | null
  flags: ReviewFlags
  provider: AiProviderName
  model: string
  /** 誤読の原因を後から追えるように保存する生レスポンス。 */
  raw: unknown
}

export interface ExtractionConfig {
  provider: AiProviderName
  apiKey: string
  model: string
  confidenceThreshold: number
}

/**
 * 環境変数から AI の設定を読む。
 *
 * 会社ごとに変える必要が出たら、integrations テーブルの設定を優先する形に拡張する。
 * 設定が無い場合は null を返し、呼び出し側は AI なしで動作を続ける（要件 8-4 と同じ考え方）。
 */
export function resolveExtractionConfig(): ExtractionConfig | null {
  const provider = process.env['AI_PROVIDER']
  if (!isAiProviderName(provider)) return null

  const apiKey =
    provider === 'openai' ? process.env['OPENAI_API_KEY'] : process.env['ANTHROPIC_API_KEY']

  if (!apiKey) return null

  const model = process.env['AI_MODEL']
  if (!model) return null

  const threshold = Number(process.env['AI_CONFIDENCE_THRESHOLD'] ?? '0.85')

  return {
    provider,
    apiKey,
    model,
    confidenceThreshold: Number.isFinite(threshold) ? Math.min(1, Math.max(0, threshold)) : 0.85,
  }
}

export function createProvider(config: ExtractionConfig): AiProvider {
  return config.provider === 'openai'
    ? createOpenAiProvider(config.apiKey, config.model)
    : createAnthropicProvider(config.apiKey, config.model)
}

/**
 * JSON テキストからオブジェクトを取り出す。
 *
 * モデルが前置きを付けてしまった場合に備え、最初の { から最後の } までを拾う。
 */
export function parseJsonObject(text: string): RawExtraction | null {
  const trimmed = text.trim()

  const candidates = [trimmed]

  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1))

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as RawExtraction
      }
    } catch {
      // 次の候補を試す
    }
  }

  return null
}

/** AI に渡すための縮小画像を作る。原本は変更しない。 */
export async function prepareImage(bytes: Uint8Array): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const resized = await sharp(bytes)
    .rotate()
    .resize(AI_IMAGE_MAX_SIDE, AI_IMAGE_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer()

  return { bytes: new Uint8Array(resized), mimeType: 'image/jpeg' }
}

/**
 * 領収書画像から情報を抽出する。
 *
 * 【失敗しても業務を止めない】
 *   AI は補助機能。読み取れなくても手入力で申請できる必要がある。
 *   例外は投げず、null を返す。
 */
export async function extractReceipt(
  imageBytes: Uint8Array,
  categories: readonly CategoryChoice[],
  config: ExtractionConfig,
): Promise<ExtractionResult | null> {
  try {
    const image = await prepareImage(imageBytes)
    const provider = createProvider(config)

    const response = await provider.extractFromImage({
      imageBytes: image.bytes,
      mimeType: image.mimeType,
      system: SYSTEM_PROMPT,
      prompt: USER_PROMPT,
    })

    const raw = parseJsonObject(response.text)
    if (raw === null) {
      console.error('[ai] 応答を JSON として解釈できませんでした', response.text.slice(0, 300))
      return null
    }

    const extraction = normaliseExtraction(raw)

    return {
      extraction,
      matchedCategory: matchCategory(extraction.categoryHint, categories),
      flags: reviewFlags(extraction, config.confidenceThreshold),
      provider: response.model === config.model ? config.provider : config.provider,
      model: response.model,
      raw: response.raw,
    }
  } catch (cause) {
    // AI の失敗で申請できなくなってはならない
    console.error('[ai] 領収書の読み取りに失敗しました', cause)
    return null
  }
}
