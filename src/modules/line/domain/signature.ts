/**
 * LINE の Webhook 署名の検証。
 *
 * 【なぜ必須か】
 *   Webhook の URL は誰でも呼べる。署名を確認しないと、
 *   「連携コードを総当たりで送る」ことが外部からできてしまう。
 *   署名が合わないものは読まずに捨てる。
 *
 * 【LINE の仕様】
 *   x-line-signature ヘッダに、チャネルシークレットを鍵とした
 *   本文の HMAC-SHA256 を base64 にした値が入る。
 *   本文は「受け取った生のまま」で計算されている。JSON に直してから
 *   組み立て直すと空白の違いで一致しなくなるため、生の文字列を使う。
 *
 * 【比較は時間を一定にする】
 *   1 文字ずつ早期に打ち切る比較は、かかった時間から正解が推測できる。
 *   timingSafeEqual を使う。
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

export type SignatureFailure = 'missing_signature' | 'missing_secret' | 'mismatch'

export type SignatureCheck = { ok: true } | { ok: false; reason: SignatureFailure }

export function verifyLineSignature(
  channelSecret: string | null | undefined,
  signature: string | null | undefined,
  rawBody: string,
): SignatureCheck {
  if (typeof channelSecret !== 'string' || channelSecret === '') {
    return { ok: false, reason: 'missing_secret' }
  }
  if (typeof signature !== 'string' || signature === '') {
    return { ok: false, reason: 'missing_signature' }
  }

  const expected = createHmac('sha256', channelSecret).update(rawBody, 'utf8').digest()

  let actual: Buffer
  try {
    actual = Buffer.from(signature, 'base64')
  } catch {
    return { ok: false, reason: 'mismatch' }
  }

  // 長さが違うと timingSafeEqual は例外を投げる。先に弾く
  if (actual.length !== expected.length) return { ok: false, reason: 'mismatch' }
  if (!timingSafeEqual(actual, expected)) return { ok: false, reason: 'mismatch' }

  return { ok: true }
}

// ── 受け取る形 ───────────────────────────────────────────────────────────────

export interface LineTextEvent {
  type: 'message'
  replyToken: string | null
  lineUserId: string
  text: string
}

export interface LineFollowEvent {
  type: 'follow' | 'unfollow'
  replyToken: string | null
  lineUserId: string
}

export type LineWebhookEvent = LineTextEvent | LineFollowEvent

/**
 * Webhook の本文から、扱う種類の出来事だけを取り出す。
 *
 * 知らない種類（スタンプ・画像・位置情報など）は黙って捨てる。
 * LINE は仕様を増やしていくので、知らないものが来ても落ちない形にする。
 */
export function parseLineEvents(payload: unknown): LineWebhookEvent[] {
  if (typeof payload !== 'object' || payload === null) return []
  const events = (payload as { events?: unknown }).events
  if (!Array.isArray(events)) return []

  const result: LineWebhookEvent[] = []

  for (const raw of events) {
    if (typeof raw !== 'object' || raw === null) continue
    const event = raw as Record<string, unknown>

    const source = event['source']
    const lineUserId =
      typeof source === 'object' && source !== null
        ? (source as { userId?: unknown }).userId
        : undefined
    if (typeof lineUserId !== 'string' || lineUserId === '') continue

    const replyToken = typeof event['replyToken'] === 'string' ? event['replyToken'] : null
    const type = event['type']

    if (type === 'follow' || type === 'unfollow') {
      result.push({ type, replyToken, lineUserId })
      continue
    }

    if (type === 'message') {
      const message = event['message']
      if (typeof message !== 'object' || message === null) continue
      const content = message as Record<string, unknown>
      if (content['type'] !== 'text') continue
      const text = content['text']
      if (typeof text !== 'string') continue
      result.push({ type: 'message', replyToken, lineUserId, text })
    }
  }

  return result
}
