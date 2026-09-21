/**
 * OpenAI の Vision API を呼ぶ。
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

const ENDPOINT = 'https://api.openai.com/v1/chat/completions'

export function createOpenAiProvider(apiKey: string, model: string): AiProvider {
  return {
    name: 'openai',
    model,

    async extractFromImage(request: VisionRequest): Promise<VisionResponse> {
      const dataUrl = `data:${request.mimeType};base64,${Buffer.from(request.imageBytes).toString('base64')}`

      const body = {
        model,
        messages: [
          { role: 'system', content: request.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: request.prompt },
              // PDF は file パート、画像は image_url パートで渡す
              request.mimeType === 'application/pdf'
                ? { type: 'file', file: { filename: 'document.pdf', file_data: dataUrl } }
                : { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
            ],
          },
        ],
        // JSON だけを返させる。前置きの文章が混ざると解釈できない。
        response_format: { type: 'json_object' },
        max_completion_tokens: request.maxTokens ?? 800,
      }

      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
      })

      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new AiProviderError(
          'openai',
          `OpenAI の呼び出しに失敗しました (${response.status}): ${detail.slice(0, 300)}`,
          response.status,
        )
      }

      const raw: unknown = await response.json()
      const text = readText(raw)

      if (text === null) {
        throw new AiProviderError('openai', 'OpenAI の応答から本文を取り出せませんでした')
      }

      return { text, model, raw }
    },
  }
}

function readText(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null

  const choices = (raw as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null

  const message = (choices[0] as { message?: unknown }).message
  if (typeof message !== 'object' || message === null) return null

  const content = (message as { content?: unknown }).content
  return typeof content === 'string' ? content : null
}
