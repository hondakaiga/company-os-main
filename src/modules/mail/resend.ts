/**
 * Resend によるメール送信。
 *
 * 【SDK を使わず fetch で呼ぶ】
 *   AI プロバイダと同じ理由。顧客が自力で運用する前提なので、
 *   依存パッケージを増やすとその更新も顧客の保守対象になる。
 */

import 'server-only'

import type { MailProvider, SendMailInput, SendMailResult } from './provider'

const ENDPOINT = 'https://api.resend.com/emails'
const TIMEOUT_MS = 20_000

export interface ResendConfig {
  apiKey: string
  fromAddress: string
  fromName: string | null
  /** true の場合、宛先を safeAddress に差し替える。 */
  safeMode: boolean
  safeAddress: string | null
}

/**
 * 環境変数と会社設定からメール設定を読む。
 * 揃っていなければ null を返し、呼び出し側は送信をスキップする。
 */
export function resolveMailConfig(
  fromAddress: string | null,
  fromName: string | null,
): ResendConfig | null {
  const apiKey = process.env['RESEND_API_KEY']
  if (!apiKey || fromAddress === null) return null

  const safeMode = process.env['MAIL_SAFE_MODE'] === 'true'
  const safeAddress = process.env['MAIL_SAFE_ADDRESS'] ?? null

  return { apiKey, fromAddress, fromName, safeMode, safeAddress }
}

export function createResendProvider(config: ResendConfig): MailProvider {
  return {
    async send(input: SendMailInput): Promise<SendMailResult> {
      // セーフモード: 本番以外から実際の宛先へ送らない
      let to = input.to
      let originalTo: string[] | undefined

      if (config.safeMode) {
        if (config.safeAddress === null) {
          return {
            ok: false,
            providerMessageId: null,
            error:
              'MAIL_SAFE_MODE が有効ですが MAIL_SAFE_ADDRESS が未設定のため、送信を中止しました。',
          }
        }
        originalTo = to
        to = [config.safeAddress]
      }

      const from =
        config.fromName === null
          ? config.fromAddress
          : `${config.fromName} <${config.fromAddress}>`

      try {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          authorization: `Bearer ${config.apiKey}`,
        }
        if (input.idempotencyKey !== undefined) {
          headers['idempotency-key'] = input.idempotencyKey
        }

        const response = await fetch(ENDPOINT, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            from,
            to,
            ...(config.safeMode ? {} : { cc: input.cc, bcc: input.bcc }),
            ...(input.replyTo !== undefined && input.replyTo.length > 0 ? { reply_to: input.replyTo } : {}),
            ...(input.attachments !== undefined && input.attachments.length > 0
              ? {
                  attachments: input.attachments.map((attachment) => ({
                    filename: attachment.filename,
                    content: Buffer.from(attachment.content).toString('base64'),
                    ...(attachment.contentType ? { content_type: attachment.contentType } : {}),
                  })),
                }
              : {}),
            subject: config.safeMode ? `[SAFE MODE] ${input.subject}` : input.subject,
            text: config.safeMode
              ? `※ セーフモードのため宛先を差し替えています。\n※ 本来の宛先: ${input.to.join(', ')}${input.cc !== undefined && input.cc.length > 0 ? `（CC: ${input.cc.join(', ')}）` : ''}\n\n${input.text}`
              : input.text,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })

        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          return {
            ok: false,
            providerMessageId: null,
            error: `Resend の呼び出しに失敗しました (${response.status}): ${detail.slice(0, 300)}`,
            ...(originalTo ? { originalTo } : {}),
          }
        }

        const body: unknown = await response.json()
        const id =
          typeof body === 'object' && body !== null && typeof (body as { id?: unknown }).id === 'string'
            ? (body as { id: string }).id
            : null

        return {
          ok: true,
          providerMessageId: id,
          error: null,
          ...(originalTo ? { originalTo } : {}),
        }
      } catch (cause) {
        return {
          ok: false,
          providerMessageId: null,
          error: cause instanceof Error ? cause.message : 'メール送信に失敗しました',
          ...(originalTo ? { originalTo } : {}),
        }
      }
    },
  }
}
