/**
 * LINE 通知の入口。業務の処理から呼ぶのはこの 1 つだけ。
 *
 * 【通知の失敗で業務を止めない】
 *   この関数は例外を外に出さない。送れなかったことは記録と console に残し、
 *   呼び出し元は先へ進む。経費の承認が「LINE が落ちていたから失敗した」では困る。
 *
 * 【宛先は出来事の種類から決まる】
 *   本人 / 承認者 / 管理者 の 3 つ。誰に送るかを呼び出し側に書かせない。
 *   承認者は admin 以上とする（この製品では承認権限が admin 以上に紐づくため）。
 *
 * 【無料枠は 1 回だけ数える】
 *   1 回の呼び出しで複数人へ送ることがあるので、残り通数は先にまとめて読み、
 *   送るたびに手元で減らす。1 通ごとに数え直すと DB を無駄に叩く。
 */

import 'server-only'

import { loadOrganizationProfileForSystem } from '@/modules/invoices/send/system-repository'
import type { Capability } from '@/modules/auth/domain/roles'

import {
  LINE_EVENT_SPECS,
  checkQuota,
  decideSend,
  renderLineMessage,
  type LineEvent,
  type MessageContext,
} from './domain/notification'
import { pushText, resolveLineConfig } from './provider'
import {
  countSentThisMonthForSystem,
  getLineTarget,
  getLineTargetsByMembers,
  getLineTargetsByCapability,
  recordLineMessage,
  type LineTarget,
} from './system-repository'
import { resolveAppUrl } from '@/modules/shared/domain/app-url'

/**
 * 承認者・管理者宛の出来事を、誰に送るか（その操作ができる人。ADR 0030）。
 * 役職の無い会社では admin / owner 全員（これまでと同じ）。
 * ここに無い管理者宛の出来事は、オーナーだけに送る（広げる方向に倒さない）。
 */
const MANAGER_CAPABILITY: Partial<Record<LineEvent, Capability>> = {
  expense_submitted: 'expense.approve',
  invoice_sent: 'invoice.send',
  // 閲覧のみ（viewer）には送らない（これまでどおり admin / owner。LINE の通数を使うため）
  performance_daily_summary: 'performance.submission',
}

export interface NotifyInput {
  organizationId: string
  event: LineEvent
  /** 宛先が「本人」の出来事で必須。 */
  memberId?: string | undefined
  /** 文面への差し込み。会社名とアプリ URL はここでは渡さない（設定と環境変数から読む）。 */
  context?: Omit<MessageContext, 'companyName' | 'appUrl'> | undefined
}

/**
 * LINE へ通知する。送れなくても例外は投げない。
 *
 * @returns 実際に送れた通数（呼び出し元が記録したい場合のため）
 */
export async function notifyLine(input: NotifyInput): Promise<number> {
  try {
    return await send(input)
  } catch (cause) {
    console.error('[line] 通知に失敗しました', input.event, cause)
    return 0
  }
}

async function send(input: NotifyInput): Promise<number> {
  const profile = await loadOrganizationProfileForSystem(input.organizationId)
  const settings = profile.settings

  // 無効・対象外のときは記録も残さない。
  // 毎回の出来事で行が増えると、本当に見たい「送れなかった」が埋もれる。
  if (!settings.line_enabled) return 0
  if (!settings.line_notify_events.includes(input.event)) return 0

  const config = resolveLineConfig()
  if (config === null) {
    console.warn('[line] LINE_CHANNEL_ACCESS_TOKEN が未設定のため送信しません')
    return 0
  }

  const targets = await resolveTargets(input, settings.line_event_recipients)
  if (targets.length === 0) return 0

  const used = await countSentThisMonthForSystem(input.organizationId)
  let quota = checkQuota(used, settings.line_monthly_quota)

  const body = renderLineMessage(input.event, {
    companyName: profile.legalName ?? profile.name,
    appUrl: resolveAppUrl(process.env) ?? '',
    ...input.context,
  })

  let sent = 0

  for (const target of targets) {
    const decision = decideSend(input.event, {
      enabled: settings.line_enabled,
      notifyEvents: settings.line_notify_events,
      accountStatus: target.status,
      quota,
    })

    if (!decision.send || target.lineUserId === null) {
      await recordLineMessage({
        organizationId: input.organizationId,
        lineAccountId: target.lineAccountId,
        eventType: input.event,
        body,
        status: 'skipped',
        reason: decision.reason ?? 'not_linked',
      })
      continue
    }

    const result = await pushText(config, target.lineUserId, body)

    await recordLineMessage({
      organizationId: input.organizationId,
      lineAccountId: target.lineAccountId,
      eventType: input.event,
      body,
      status: result.ok ? 'sent' : 'failed',
      reason: result.error,
    })

    if (result.ok) {
      sent += 1
      quota = checkQuota(quota.used + 1, quota.quota)
    }
  }

  return sent
}

/**
 * 送信先を決める。
 *
 * 本人宛の出来事は、宛先を設定で変えられない。
 * 給与や精算の通知を他人へ回せる余地を作らないためである。
 *
 * 管理者宛の出来事は、会社設定で指名があればその人たちだけに送る。
 * 指名が無ければ、その操作ができる人全員に送る（役職の無い会社では admin / owner 全員。設定しなくても届く状態を既定にする）。
 */
async function resolveTargets(
  input: NotifyInput,
  eventRecipients: Record<string, string[]>,
): Promise<LineTarget[]> {
  const audience = LINE_EVENT_SPECS[input.event].audience

  if (audience === 'self') {
    if (input.memberId === undefined) {
      console.warn('[line] 本人宛の通知に memberId が渡されていません', input.event)
      return []
    }
    const target = await getLineTarget(input.organizationId, input.memberId)
    return target === null ? [] : [target]
  }

  const named = eventRecipients[input.event] ?? []
  if (named.length > 0) {
    return getLineTargetsByMembers(input.organizationId, named)
  }

  return getLineTargetsByCapability(input.organizationId, MANAGER_CAPABILITY[input.event] ?? 'organization.manage')
}

// =============================================================================
// テスト送信
//
// 【なぜ要るのか】
//   連携できても「本当に通知が届くか」は、経費の申請や精算を実際に起こすまで
//   分からない。本番のデータを 1 件作らないと確かめられない、というのは筋が悪い。
//   管理者が自分宛に 1 通送って、経路が通っていることだけを確かめられるようにする。
//
// 【テストでも上限は数える】
//   無料枠を消費する点は通常の通知と同じ。記録も残す（event_type = 'test'）。
//   「どの出来事を通知するか」の設定は見ない。設定を変えずに試せることが目的のため。
// =============================================================================

/** テスト送信の結果。画面にそのまま出せる日本語を返す。 */
export interface LineTestResult {
  ok: boolean
  message: string
}

export async function sendLineTest(
  organizationId: string,
  memberId: string,
): Promise<LineTestResult> {
  try {
    const profile = await loadOrganizationProfileForSystem(organizationId)

    if (!profile.settings.line_enabled) {
      return { ok: false, message: 'LINE 通知が無効です。会社設定で有効にしてください。' }
    }

    const config = resolveLineConfig()
    if (config === null) {
      return {
        ok: false,
        message:
          'LINE_CHANNEL_ACCESS_TOKEN が設定されていません。Vercel の環境変数をご確認ください。',
      }
    }

    const target = await getLineTarget(organizationId, memberId)
    if (target === null || target.status !== 'linked' || target.lineUserId === null) {
      return {
        ok: false,
        message:
          target?.status === 'blocked'
            ? '公式アカウントがブロックされています。ブロックを解除してからお試しください。'
            : 'まだ LINE が連携されていません。先に連携してください。',
      }
    }

    const used = await countSentThisMonthForSystem(organizationId)
    const quota = checkQuota(used, profile.settings.line_monthly_quota)

    if (quota.state === 'exhausted') {
      return {
        ok: false,
        message: `今月の上限（${quota.quota} 通）に達しているため送れません。`,
      }
    }

    const body =
      `【${profile.legalName ?? profile.name}】テスト送信です。\n` +
      'この文が届いていれば、LINE 通知は正しく設定できています。\n' +
      '実際の通知は、経費の申請や精算などの出来事が起きたときに届きます。'

    const result = await pushText(config, target.lineUserId, body)

    await recordLineMessage({
      organizationId,
      lineAccountId: target.lineAccountId,
      eventType: 'test',
      body,
      status: result.ok ? 'sent' : 'failed',
      reason: result.error,
    })

    return result.ok
      ? {
          ok: true,
          message: `テスト送信しました。LINE をご確認ください。今月の残りは ${quota.remaining - 1} 通です。`,
        }
      : { ok: false, message: result.error ?? '送信できませんでした。' }
  } catch (cause) {
    console.error('[line] テスト送信に失敗しました', cause)
    return { ok: false, message: '送信できませんでした。しばらく待ってからお試しください。' }
  }
}
