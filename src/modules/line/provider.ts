/**
 * LINE Messaging API を呼ぶ部分。
 *
 * 【SDK を使わず fetch で呼ぶ】
 *   Resend・AI プロバイダと同じ理由。顧客が自力で運用する前提なので、
 *   依存パッケージを増やすとその更新も顧客の保守対象になる。
 *   使うのは 3 つの endpoint だけで、SDK を入れるほどの量ではない。
 *
 * 【ここでは業務判断をしない】
 *   送るかどうかは domain/notification.ts が決める。
 *   このファイルは「渡された文を、渡された相手に送る」だけを行う。
 *
 * 【失敗しても例外を投げない】
 *   通知の失敗で経費の承認や請求書の発行を止めない。
 *   結果は戻り値で返し、呼び出し側が記録する。
 */

import 'server-only'

const PUSH_ENDPOINT = 'https://api.line.me/v2/bot/message/push'
const REPLY_ENDPOINT = 'https://api.line.me/v2/bot/message/reply'
const TIMEOUT_MS = 15_000

export interface LineConfig {
  channelAccessToken: string
}

/**
 * 環境変数からチャネルの設定を読む。
 * 揃っていなければ null を返し、呼び出し側は送信をスキップする。
 */
export function resolveLineConfig(): LineConfig | null {
  const channelAccessToken = process.env['LINE_CHANNEL_ACCESS_TOKEN']
  if (channelAccessToken === undefined || channelAccessToken === '') return null
  return { channelAccessToken }
}

export interface LineSendResult {
  ok: boolean
  /** 失敗した理由。記録と画面表示に使う。 */
  error: string | null
  /** 相手にブロックされている・友だちでない場合に true。送信先の状態を直す必要がある。 */
  unreachable: boolean
}

async function post(
  endpoint: string,
  config: LineConfig,
  body: unknown,
  retryKey?: string,
): Promise<LineSendResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.channelAccessToken}`,
    }
    // 同じ鍵で送り直しても二重に届かない（再送で通数を無駄にしないため）
    if (retryKey !== undefined) headers['X-Line-Retry-Key'] = retryKey

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (response.ok) return { ok: true, error: null, unreachable: false }

    const detail = await response.text().catch(() => '')
    // 403 は「友だちでない・ブロックされている」。送信先の状態の問題で、再送しても直らない
    const unreachable = response.status === 403 || response.status === 404

    return {
      ok: false,
      error: `LINE への送信に失敗しました（HTTP ${response.status}）${detail === '' ? '' : `: ${detail.slice(0, 300)}`}`,
      unreachable,
    }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    return { ok: false, error: `LINE に接続できませんでした: ${reason}`, unreachable: false }
  } finally {
    clearTimeout(timer)
  }
}

/** 本人へ送る（友だち追加済みであることが前提）。 */
export async function pushText(
  config: LineConfig,
  lineUserId: string,
  text: string,
  retryKey?: string,
): Promise<LineSendResult> {
  return post(
    PUSH_ENDPOINT,
    config,
    { to: lineUserId, messages: [{ type: 'text', text }] },
    retryKey,
  )
}

/**
 * 届いた発言に返事をする。
 *
 * 返信は無料枠を消費しない（LINE の仕様で、応答メッセージは通数に数えない）。
 * そのため連携の案内はすべて返信で返す。
 */
export async function replyText(
  config: LineConfig,
  replyToken: string,
  text: string,
): Promise<LineSendResult> {
  return post(REPLY_ENDPOINT, config, {
    replyToken,
    messages: [{ type: 'text', text }],
  })
}

const PROFILE_ENDPOINT = 'https://api.line.me/v2/bot/profile'

/**
 * この公式アカウントから見て、その LINE ユーザー ID が「友だち」として見えるか（2026-11-01）。
 *
 * LINE ログインで確かめた ID を通知の宛先としてつなぐ前に使う（link-direct.ts）。
 *   found     … 友だちで、この ID に通知を送れる
 *   not_found … 友だちでない、または ID が別のプロバイダーのもの（ログインと通知のチャネルを
 *               別のプロバイダーに作っていると、同じ人でも ID が違い、つないでも通知が届かない）
 *   error     … LINE に問い合わせられなかった
 * プロフィールの中身（名前・画像）は使わない。存在の確認だけに使う。
 */
export async function checkFriend(
  config: LineConfig,
  lineUserId: string,
): Promise<'found' | 'not_found' | 'error'> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await fetch(`${PROFILE_ENDPOINT}/${encodeURIComponent(lineUserId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.channelAccessToken}` },
      signal: controller.signal,
      cache: 'no-store',
    })
    await response.text().catch(() => '')
    if (response.ok) return 'found'
    return response.status === 404 ? 'not_found' : 'error'
  } catch {
    return 'error'
  } finally {
    clearTimeout(timer)
  }
}
