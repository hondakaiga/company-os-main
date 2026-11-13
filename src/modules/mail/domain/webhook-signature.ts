/**
 * Resend Webhook の署名検証（Svix 形式）。
 *
 * 【なぜ必須か】
 *   /api/webhooks/resend は誰でも呼べる URL。署名を確かめなければ、
 *   第三者が偽の配信結果を書き込めてしまう（docs/integrations.md 5-8）。
 *
 * 【仕様】
 *   ヘッダ: svix-id / svix-timestamp / svix-signature（"v1,<base64>" を空白区切りで複数）
 *   署名対象: `${svix-id}.${svix-timestamp}.${生の本文}`
 *   鍵: RESEND_WEBHOOK_SECRET（"whsec_" に続く base64）をデコードしたもの
 *   方式: HMAC-SHA256。時刻が 5 分以上ずれたものは再送攻撃とみなして拒否する。
 *
 * 外部ライブラリ（svix）を入れずに node:crypto だけで実装する（要件 14: 依存を増やさない）。
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60

export interface SignatureHeaders {
  id: string | null
  timestamp: string | null
  signature: string | null
}

export type SignatureCheck =
  | { ok: true }
  | { ok: false; reason: 'missing_headers' | 'invalid_secret' | 'timestamp_out_of_range' | 'signature_mismatch' }

function decodeSecret(secret: string): Buffer | null {
  const body = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret
  if (body === '' || !/^[A-Za-z0-9+/=]+$/.test(body)) return null
  const key = Buffer.from(body, 'base64')
  return key.length > 0 ? key : null
}

export function signPayload(secret: string, id: string, timestamp: string, rawBody: string): string {
  const key = decodeSecret(secret)
  if (key === null) throw new Error('RESEND_WEBHOOK_SECRET の形式が正しくありません')
  return createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64')
}

export function verifyWebhookSignature(
  secret: string,
  headers: SignatureHeaders,
  rawBody: string,
  nowSeconds: number,
): SignatureCheck {
  const { id, timestamp, signature } = headers
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing_headers' }

  const key = decodeSecret(secret)
  if (key === null) return { ok: false, reason: 'invalid_secret' }

  const sentAt = Number(timestamp)
  if (!Number.isInteger(sentAt) || Math.abs(nowSeconds - sentAt) > SIGNATURE_TOLERANCE_SECONDS) {
    return { ok: false, reason: 'timestamp_out_of_range' }
  }

  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest()

  // 鍵の切り替え中は複数の署名が並ぶ。どれか 1 つが一致すればよい
  for (const part of signature.split(' ')) {
    const [version, value] = part.split(',', 2)
    if (version !== 'v1' || value === undefined) continue

    const given = Buffer.from(value, 'base64')
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true }
  }

  return { ok: false, reason: 'signature_mismatch' }
}
