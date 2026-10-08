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
import type { MemberRole } from '@/modules/auth/domain/roles'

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
  getLineTargetsByRole,
  recordLineMessage,
  type LineTarget,
} from './system-repository'

/** 承認者・管理者として通知を受け取るロール。 */
const MANAGER_ROLES: readonly MemberRole[] = ['admin', 'owner']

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

  const targets = await resolveTargets(input)
  if (targets.length === 0) return 0

  const used = await countSentThisMonthForSystem(input.organizationId)
  let quota = checkQuota(used, settings.line_monthly_quota)

  const body = renderLineMessage(input.event, {
    companyName: profile.legalName ?? profile.name,
    appUrl: process.env['NEXT_PUBLIC_APP_URL'] ?? '',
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

async function resolveTargets(input: NotifyInput): Promise<LineTarget[]> {
  const audience = LINE_EVENT_SPECS[input.event].audience

  if (audience === 'self') {
    if (input.memberId === undefined) {
      console.warn('[line] 本人宛の通知に memberId が渡されていません', input.event)
      return []
    }
    const target = await getLineTarget(input.organizationId, input.memberId)
    return target === null ? [] : [target]
  }

  return getLineTargetsByRole(input.organizationId, MANAGER_ROLES)
}
