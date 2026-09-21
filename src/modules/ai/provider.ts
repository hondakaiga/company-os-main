/**
 * AI プロバイダの抽象化。
 *
 * 【プロバイダ固有の実装を UI 層に漏らさない】
 *   OpenAI と Claude を交換可能にする（要件 9-3）。
 *   呼び出し側は「画像を渡すと JSON が返る」ことだけを知っていればよい。
 *
 * 【SDK を使わず fetch で呼ぶ理由】
 *   顧客が自力で運用する前提なので、依存パッケージを増やしたくない（要件 14）。
 *   1 回の API 呼び出しのために SDK を入れると、その更新も顧客の保守対象になる。
 */

export type AiProviderName = 'openai' | 'anthropic'

export function isAiProviderName(value: unknown): value is AiProviderName {
  return value === 'openai' || value === 'anthropic'
}

export interface VisionRequest {
  /** 画像（AI に渡すために縮小済み）または PDF のバイト列。 */
  imageBytes: Uint8Array
  /** 画像の MIME タイプ、または 'application/pdf'。PDF はそのまま文書として渡す。 */
  mimeType: string
  /** 応答の最大トークン数。省略時は 800。 */
  maxTokens?: number
  /** システム指示。 */
  system: string
  /** ユーザー指示。 */
  prompt: string
}

export interface VisionResponse {
  /** モデルが返した生のテキスト。JSON の抽出は呼び出し側で行う。 */
  text: string
  /** 実際に使われたモデル名。ai_reviews に記録する。 */
  model: string
  /** 生のレスポンス。誤読の原因を後から追えるように保存する。 */
  raw: unknown
}

export interface AiProvider {
  readonly name: AiProviderName
  readonly model: string

  /** 画像または PDF を渡して JSON テキストを得る。 */
  extractFromImage(request: VisionRequest): Promise<VisionResponse>
}

/** API 呼び出しの上限時間。Vercel の実行時間制限に収める。 */
export const AI_REQUEST_TIMEOUT_MS = 45_000

export class AiProviderError extends Error {
  readonly provider: AiProviderName
  readonly status: number | null

  constructor(provider: AiProviderName, message: string, status: number | null = null) {
    super(message)
    this.name = 'AiProviderError'
    this.provider = provider
    this.status = status
  }
}
