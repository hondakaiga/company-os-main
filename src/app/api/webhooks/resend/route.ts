/**
 * Resend の Webhook（送信したメールの配信結果）。
 *
 * 【Resend 側の設定】（使う場合だけ。無くても送信はできる）
 *   Webhooks → Add Endpoint
 *     URL    : https://<Company OS の URL>/api/webhooks/resend
 *     Events : email.delivered / email.bounced / email.complained
 *   作成後に表示される Signing Secret（whsec_…）を Vercel の環境変数 RESEND_WEBHOOK_SECRET に入れる。
 *   受け取った請求書のメール取り込み（email.received）は外した（2026-11-13・ADR 0034）。届いても何もしない。
 *
 * 【署名検証は必須】
 *   この URL は誰でも呼べる。署名が合わないものは 401 で拒否し、何も処理しない。
 *
 * 【応答コード】
 *   200 … 記録した、または記録する対象ではなかった（Resend は再送しない）
 *   401 … 署名が不正（再送されても同じ結果）
 *   500 … 一時的な失敗。Resend が時間をおいて再送する
 */

import { NextResponse, type NextRequest } from 'next/server'

import { verifyWebhookSignature } from '@/modules/mail/domain/webhook-signature'
import { handleResendWebhook } from '@/modules/mail/resend-webhook'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const secret = process.env['RESEND_WEBHOOK_SECRET']
  if (!secret) {
    console.error('[webhook] RESEND_WEBHOOK_SECRET が未設定のため、Webhook を受け付けません')
    return NextResponse.json({ error: 'webhook secret is not configured' }, { status: 500 })
  }

  // 署名は「生の本文」に対して計算されている。JSON として読み直す前に検証する
  const rawBody = await request.text()
  const check = verifyWebhookSignature(
    secret,
    {
      id: request.headers.get('svix-id'),
      timestamp: request.headers.get('svix-timestamp'),
      signature: request.headers.get('svix-signature'),
    },
    rawBody,
    Math.floor(Date.now() / 1000),
  )

  if (!check.ok) {
    console.warn('[webhook] 署名の検証に失敗しました', check.reason)
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 })
  }

  try {
    const outcome = await handleResendWebhook(payload)
    return NextResponse.json(outcome)
  } catch (cause) {
    console.error('[webhook] 処理に失敗しました。Resend の再送を待ちます', cause)
    return NextResponse.json({ error: 'temporary failure' }, { status: 500 })
  }
}
