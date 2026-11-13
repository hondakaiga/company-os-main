import { describe, expect, it } from 'vitest'

import { signPayload, verifyWebhookSignature } from '@/modules/mail/domain/webhook-signature'

describe('Webhook の署名検証（Svix 形式）', () => {
  const secret = `whsec_${Buffer.from('test-secret-key-0123456789').toString('base64')}`
  const body = '{"type":"email.received","data":{"email_id":"abc"}}'
  const now = 1_790_000_000
  const id = 'msg_1'
  const timestamp = String(now)
  const signature = `v1,${signPayload(secret, id, timestamp, body)}`

  it('正しい署名を受け入れる（鍵の切り替え中で複数並んでいても）', () => {
    expect(verifyWebhookSignature(secret, { id, timestamp, signature }, body, now)).toEqual({ ok: true })
    expect(
      verifyWebhookSignature(secret, { id, timestamp, signature: `v1,AAAA ${signature}` }, body, now),
    ).toEqual({ ok: true })
  })
  it('本文が 1 文字でも違えば拒否する', () => {
    const result = verifyWebhookSignature(secret, { id, timestamp, signature }, body.replace('abc', 'abd'), now)
    expect(result).toEqual({ ok: false, reason: 'signature_mismatch' })
  })
  it('別の鍵の署名は拒否する', () => {
    const other = `whsec_${Buffer.from('another-key').toString('base64')}`
    expect(verifyWebhookSignature(other, { id, timestamp, signature }, body, now).ok).toBe(false)
  })
  it('5 分以上ずれた時刻は拒否する（再送攻撃の防止）', () => {
    expect(verifyWebhookSignature(secret, { id, timestamp, signature }, body, now + 301)).toEqual({
      ok: false,
      reason: 'timestamp_out_of_range',
    })
  })
  it('ヘッダが欠けていれば拒否する', () => {
    expect(verifyWebhookSignature(secret, { id: null, timestamp, signature }, body, now)).toEqual({
      ok: false,
      reason: 'missing_headers',
    })
  })
})
