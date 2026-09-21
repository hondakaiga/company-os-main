/**
 * Claude の Messages API を呼ぶ。
 *
 * 【API キーはサーバーのみ】
 *   このファイルは server-only。クライアントから import できない。
 */

import 'server-only'

import {
  AI_REQUEST_TIMEOUT_MS,
  AiProviderError,
  type AiProvider,
  type VisionRequest,
  type VisionResponse,
} from './provider'

const ENDPOINT = 'https://api.anthropic.com/v1/messages'
const API_VERSION = '2023-06-01'

export function createAnthropicProvider(apiKey: string, model: string): AiProvider {
  return {
    name: 'anthropic',
    model,

    async extractFromImage(request: VisionRequest): Promise<VisionResponse> {
      const data = Buffer.from(request.imageBytes).toString('base64')
      // PDF は document ブロック、画像は image ブロックで渡す
      const attachment =
        request.mimeType === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
          : { type: 'image', source: { type: 'base64', media_type: request.mimeType, data } }

      const body = {
        model,
        max_tokens: request.maxTokens ?? 800,
        system: request.system,
        messages: [
          {
            role: 'user',
            content: [
              attachment,
              { type: 'text', text: request.prompt },
            ],
          },
        ],
      }

      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': API_VERSION,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
      })

      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new AiProviderError(
          'anthropic',
          `Claude の呼び出しに失敗しました (${response.status}): ${detail.slice(0, 300)}`,
          response.status,
        )
      }

      const raw: unknown = await response.json()
      const text = readText(raw)

      if (text === null) {
        throw new AiProviderError('anthropic', 'Claude の応答から本文を取り出せませんでした')
      }

      return { text, model, raw }
    },
  }
}

function readText(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null

  const content = (raw as { content?: unknown }).content
  if (!Array.isArray(content)) return null

  const parts = content
    .filter((part): part is { type: string; text: string } => {
      if (typeof part !== 'object' || part === null) return false
      const candidate = part as { type?: unknown; text?: unknown }
      return candidate.type === 'text' && typeof candidate.text === 'string'
    })
    .map((part) => part.text)

  return parts.length > 0 ? parts.join('\n') : null
}
