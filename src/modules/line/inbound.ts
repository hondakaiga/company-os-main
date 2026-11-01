/**
 * LINE から届いた出来事の処理。
 *
 * 【扱うのは 3 つだけ】
 *   友だち追加（follow）   … 連携のやり方を返す
 *   発言（message/text）   … 連携コードを探して紐付ける
 *   ブロック（unfollow）   … 送っても届かないので記録する
 *
 * 【返信は無料枠を消費しない】
 *   LINE の仕様で、応答メッセージ（replyToken を使う返信）は通数に数えない。
 *   そのため連携の案内はすべて返信で行い、push は業務の通知だけに使う。
 *
 * 【総当たりを通さない】
 *   連携コードは 6 桁しかない。署名検証（route.ts）で外部からの呼び出しを
 *   先に弾いているうえ、コードは 10 分で切れ、使うと即座に消える。
 */

import 'server-only'

import {
  extractLinkCode,
  renderLinkFailure,
  renderLinkSuccess,
} from './domain/notification'
import { parseLineEvents } from './domain/signature'
import { resolveLineLoginConfig } from './login-provider'
import { replyText, resolveLineConfig } from './provider'
import {
  getMemberDisplayName,
  linkLineAccountByCode,
  markLineBlocked,
} from './system-repository'

const FOLLOW_GUIDE =
  '友だち追加ありがとうございます。\n' +
  '通知を受け取るには連携が必要です。\n\n' +
  '1. 業務アプリを開く\n' +
  '2.「LINE 連携」で 6 桁のコードを出す\n' +
  '3. そのコードをこのトークに送る\n\n' +
  'コードは 10 分で切れます。切れたら出し直してください。'

/**
 * LINE ログインのチャネルがある会社（リッチメニューが LIFF で開く）向けの案内（2026-11-01）。
 * メニューから開いてメールアドレスでログインすれば、その場でこの LINE とつながる（liff-login.tsx）。
 */
const FOLLOW_GUIDE_LIFF =
  '友だち追加ありがとうございます。\n\n' +
  'トーク画面の下のメニューを押し、会社に登録したメールアドレスで 1 回だけログインしてください。' +
  'この LINE とつながり、通知が届くようになります。次からはメニューを押すだけで開きます。'

const UNKNOWN_TEXT_GUIDE =
  'このアカウントは通知の配信専用です。個別のご返信はできません。\n\n' +
  '連携する場合は、業務アプリの「LINE 連携」に出ている 6 桁の数字を送ってください。'

export interface InboundOutcome {
  handled: number
  linked: number
  blocked: number
}

export async function handleLineWebhook(payload: unknown): Promise<InboundOutcome> {
  const events = parseLineEvents(payload)
  const config = resolveLineConfig()
  const outcome: InboundOutcome = { handled: 0, linked: 0, blocked: 0 }

  for (const event of events) {
    outcome.handled += 1

    // 発言を先に扱う。残りは友だち追加とブロックだけになる
    if (event.type !== 'message') {
      if (event.type === 'unfollow') {
        await markLineBlocked(event.lineUserId)
        outcome.blocked += 1
      } else if (config !== null && event.replyToken !== null) {
        await replyText(config, event.replyToken, resolveLineLoginConfig() === null ? FOLLOW_GUIDE : FOLLOW_GUIDE_LIFF)
      }
      continue
    }

    const code = extractLinkCode(event.text)

    if (code === null) {
      if (config !== null && event.replyToken !== null) {
        await replyText(config, event.replyToken, UNKNOWN_TEXT_GUIDE)
      }
      continue
    }

    const result = await linkLineAccountByCode(code, event.lineUserId, null)

    if (!result.ok) {
      if (config !== null && event.replyToken !== null) {
        await replyText(config, event.replyToken, renderLinkFailure(result.reason ?? ''))
      }
      continue
    }

    outcome.linked += 1

    if (config !== null && event.replyToken !== null && result.organizationId !== undefined) {
      const name =
        result.memberId === undefined
          ? 'ご本人'
          : await getMemberDisplayName(result.organizationId, result.memberId)

      // 会社名は返信に必要なので、連携できた組織のものを使う
      const { loadOrganizationProfileForSystem } = await import(
        '@/modules/invoices/send/system-repository'
      )
      const profile = await loadOrganizationProfileForSystem(result.organizationId)

      await replyText(
        config,
        event.replyToken,
        renderLinkSuccess(profile.legalName ?? profile.name, name),
      )
    }
  }

  return outcome
}
