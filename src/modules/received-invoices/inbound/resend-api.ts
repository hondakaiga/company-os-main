/**
 * Resend の受信メール API（Inbound）。
 *
 *   Webhook（email.received）には本文や添付の中身が入っていない。
 *   メール ID を使って、添付の一覧とダウンロード用 URL を取りに行く。
 *
 *   GET /emails/receiving/{email_id}/attachments
 *     → { data: [{ id, filename, content_type, size, download_url, expires_at }] }
 *
 * SDK を使わず fetch で呼ぶ（mail/resend.ts と同じ理由）。
 */

import 'server-only'

import { z } from 'zod'

const API = 'https://api.resend.com'
const TIMEOUT_MS = 20_000

const attachmentSchema = z.object({
  id: z.string(),
  filename: z.string().nullable().optional(),
  content_type: z.string().nullable().optional(),
  size: z.number().nullable().optional(),
  download_url: z.string().url(),
})

export type InboundAttachment = z.infer<typeof attachmentSchema>

function apiKey(): string {
  const key = process.env['RESEND_API_KEY']
  if (!key) throw new Error('RESEND_API_KEY が未設定のため、受信メールの添付を取得できません')
  return key
}

export async function listInboundAttachments(emailId: string): Promise<InboundAttachment[]> {
  const response = await fetch(`${API}/emails/receiving/${encodeURIComponent(emailId)}/attachments`, {
    headers: { authorization: `Bearer ${apiKey()}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`受信メールの添付一覧を取得できませんでした (${response.status}): ${detail.slice(0, 200)}`)
  }

  const body = z.object({ data: z.array(attachmentSchema) }).parse(await response.json())
  return body.data
}

/** 添付の中身を取得する。download_url は期限付きの署名付き URL。 */
export async function downloadInboundAttachment(attachment: InboundAttachment, maxBytes: number): Promise<Uint8Array> {
  if (attachment.size != null && attachment.size > maxBytes) {
    throw new Error(`添付ファイルが大きすぎます（${attachment.size} バイト）`)
  }

  // URL は Webhook の本文ではなく、API キーで認証した Resend の API から受け取ったもの
  const url = new URL(attachment.download_url)
  if (url.protocol !== 'https:') throw new Error('添付ファイルのダウンロード先が https ではありません')

  // download_url は署名付き URL。まず認証なしで取り、拒否されたら Resend の API キーを付けて取り直す
  // （署名付き URL に余計な Authorization ヘッダを付けると拒否する保存先があるため、最初は付けない）
  let response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if ((response.status === 401 || response.status === 403) && url.hostname.endsWith('resend.com')) {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${apiKey()}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  }
  if (!response.ok) throw new Error(`添付ファイルを取得できませんでした (${response.status})`)

  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxBytes) throw new Error(`添付ファイルが大きすぎます（${bytes.byteLength} バイト）`)
  return bytes
}
