/**
 * LINE の Webhook（連携コードの受け取り・友だち追加・ブロック）。
 *
 * 【LINE 側の設定】
 *   LINE公式アカウントマネージャー → 設定 → Messaging API
 *     Webhook URL : https://<Company OS の URL>/api/webhooks/line
 *   設定 → 応答設定
 *     Webhook        : オン
 *     応答メッセージ : オフ（自動返信が連携コードの受け取りを邪魔するため）
 *   チャネルシークレットを Vercel の環境変数 LINE_CHANNEL_SECRET に入れる。
 *   チャネルアクセストークン（長期）を LINE_CHANNEL_ACCESS_TOKEN に入れる。
 *
 * 【署名検証は必須】
 *   この URL は誰でも呼べる。署名が合わないものは本文を読まずに 401 で捨てる。
 *   検証せずに処理すると、連携コードの総当たりが外部からできてしまう。
 *
 * 【応答コード】
 *   200 … 処理した、または扱う対象ではなかった
 *   401 … 署名が不正
 *   500 … 一時的な失敗。LINE は Webhook を再送しないので、記録して気づけるようにする
 *
 * 【必ず素早く返す】
 *   LINE は応答が遅いと配信エラーとして扱う。重い処理はここに書かない。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { verifyLineSignature } from '@/modules/line/domain/signature'
import { handleLineWebhook } from '@/modules/line/inbound'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function POST(request: NextRequest) {
  const secret = process.env['LINE_CHANNEL_SECRET']
  if (secret === undefined || secret === '') {
    console.error('[line] LINE_CHANNEL_SECRET が未設定のため、Webhook を受け付けません')
    return NextResponse.json({ error: 'webhook secret is not configured' }, { status: 500 })
  }

  // 署名は「生の本文」に対して計算されている。JSON に直す前に検証する
  const rawBody = await request.text()
  const check = verifyLineSignature(secret, request.headers.get('x-line-signature'), rawBody)

  if (!check.ok) {
    console.warn('[line] 署名の検証に失敗しました', check.reason)
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 })
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 })
  }

  try {
    const outcome = await handleLineWebhook(payload)
    return NextResponse.json(outcome)
  } catch (cause) {
    console.error('[line] Webhook の処理に失敗しました', cause)
    return NextResponse.json({ error: 'temporary failure' }, { status: 500 })
  }
}

/**
 * LINE の「検証」ボタンと、設定確認のための GET。
 *
 * LINE Developers の検証は POST で空の events を送るため上の処理で足りるが、
 * ブラウザで URL を開いたときに 404 だと「URL が違うのでは」と悩むことになる。
 */
export function GET() {
  const configured =
    (process.env['LINE_CHANNEL_SECRET'] ?? '') !== '' &&
    (process.env['LINE_CHANNEL_ACCESS_TOKEN'] ?? '') !== ''

  return NextResponse.json({
    endpoint: 'line-webhook',
    configured,
    message: configured
      ? 'LINE の Webhook を受け付けられる状態です。'
      : 'LINE_CHANNEL_SECRET または LINE_CHANNEL_ACCESS_TOKEN が未設定です。',
  })
}
