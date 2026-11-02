/**
 * LINE 連携の読み書き（ログイン中の利用者が存在しない場面）。
 *
 * 使うのは次の 2 つだけ。
 *   1. Webhook の受信  … LINE からの呼び出しにはユーザーコンテキストが無い
 *   2. 通知の送信       … 承認や精算の裏側で動き、送信先は本人とは限らない
 *
 * 秘密キーを使うため RLS が効かない。
 * organization_id による絞り込みを**必ず自分で書くこと**。
 */

import 'server-only'

import { z } from 'zod'

import { licensedFeatures } from '@/lib/license/license'
import { LICENSE_PUBLIC_KEY_PEM } from '@/lib/license/public-key'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  accessOf,
  can,
  isCapability,
  isMemberRole,
  type Capability,
  type MemberRole,
} from '@/modules/auth/domain/roles'

import { monthStartJstIso } from './repository'
import type { LineAccountStatus } from './repository'

const linkResultSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
  organization_id: z.string().optional(),
  member_id: z.string().optional(),
})

export interface LinkResult {
  ok: boolean
  reason?: string
  organizationId?: string
  memberId?: string
}

/** 連携コードを照合して紐付ける（Webhook から）。 */
export async function linkLineAccountByCode(
  code: string,
  lineUserId: string,
  displayName: string | null,
): Promise<LinkResult> {
  const supabase = createAdminClient()
  const { data, error } = await supabase.rpc('link_line_account', {
    target_code: code,
    target_line_user_id: lineUserId,
    target_display_name: displayName,
  })

  if (error) throw new Error(`LINE の紐付けに失敗しました: ${error.message}`)
  const parsed = linkResultSchema.parse(data)

  return {
    ok: parsed.ok,
    ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
    ...(parsed.organization_id !== undefined ? { organizationId: parsed.organization_id } : {}),
    ...(parsed.member_id !== undefined ? { memberId: parsed.member_id } : {}),
  }
}

/** ブロックされたことを記録する（Webhook の unfollow から）。 */
export async function markLineBlocked(lineUserId: string): Promise<void> {
  const supabase = createAdminClient()
  const { error } = await supabase.rpc('mark_line_blocked', {
    target_line_user_id: lineUserId,
  })
  if (error) throw new Error(`ブロック状態を記録できませんでした: ${error.message}`)
}

export interface LineTarget {
  lineAccountId: string
  lineUserId: string | null
  status: LineAccountStatus
}

const targetRowSchema = z.object({
  id: z.string(),
  line_user_id: z.string().nullable(),
  status: z.enum(['pending', 'linked', 'unlinked', 'blocked']),
})

/** 送信先を 1 人ぶん読む。未連携なら null。 */
export async function getLineTarget(
  organizationId: string,
  memberId: string,
): Promise<LineTarget | null> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('line_accounts')
    .select('id, line_user_id, status')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .maybeSingle()

  if (error) throw new Error(`送信先を読めませんでした: ${error.message}`)
  if (data === null) return null

  const row = targetRowSchema.parse(data)
  return { lineAccountId: row.id, lineUserId: row.line_user_id, status: row.status }
}

/** 役割で送信先をまとめて読む（承認者・管理者への通知に使う）。 */
export async function getLineTargetsByRole(
  organizationId: string,
  roles: readonly MemberRole[],
): Promise<LineTarget[]> {
  const supabase = createAdminClient()

  const { data: members, error: memberError } = await supabase
    .from('organization_members')
    .select('id')
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .eq('is_active', true)
    .in('role', roles)

  if (memberError) throw new Error(`送信先を読めませんでした: ${memberError.message}`)
  const memberIds = (members ?? []).map((row) => z.object({ id: z.string() }).parse(row).id)
  if (memberIds.length === 0) return []

  const { data, error } = await supabase
    .from('line_accounts')
    .select('id, line_user_id, status')
    .eq('organization_id', organizationId)
    .in('member_id', memberIds)

  if (error) throw new Error(`送信先を読めませんでした: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = targetRowSchema.parse(row)
    return { lineAccountId: parsed.id, lineUserId: parsed.line_user_id, status: parsed.status }
  })
}

/**
 * その操作ができる人を送信先にする（承認者・管理者への通知に使う。ADR 0030）。
 * 役職の無い会社では、これまでどおり admin / owner になる（admin の既定はどの管理の操作もできるため）。
 * 鍵は署名と会社の番号を確かめてから使う（画面と同じ）。
 */
export async function getLineTargetsByCapability(
  organizationId: string,
  capability: Capability,
): Promise<LineTarget[]> {
  const supabase = createAdminClient()

  const [membersResult, licensesResult] = await Promise.all([
    supabase
      .from('organization_members')
      .select('id, role, custom_role_id')
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      .eq('is_active', true),
    supabase.from('organization_licenses').select('license_key, revoked_at').eq('organization_id', organizationId),
  ])

  // 043 を流す前の DB（役職・鍵の列や表が無い）では、ロールだけで決める
  if (membersResult.error || licensesResult.error) {
    return getLineTargetsByRole(organizationId, ['admin', 'owner'])
  }

  const features = licensedFeatures(
    (licensesResult.data ?? []).map((row) => ({ licenseKey: row.license_key, revokedAt: row.revoked_at })),
    organizationId,
    LICENSE_PUBLIC_KEY_PEM,
  )

  const roleIds = [
    ...new Set((membersResult.data ?? []).map((row) => row.custom_role_id).filter((id): id is string => id !== null)),
  ]
  const roles = new Map<string, { name: string; capabilities: Capability[] }>()
  if (features.has('custom_roles') && roleIds.length > 0) {
    const { data, error } = await supabase
      .from('organization_roles')
      .select('id, name, capabilities, is_active')
      .eq('organization_id', organizationId)
      .in('id', roleIds)
    if (error) throw new Error(`送信先を読めませんでした: ${error.message}`)
    for (const row of data ?? []) {
      // 無効にした役職の人は何もできない（DB と同じ）
      roles.set(row.id, { name: row.name, capabilities: row.is_active ? row.capabilities.filter(isCapability) : [] })
    }
  }

  const memberIds = (membersResult.data ?? [])
    .filter((row) => {
      if (!isMemberRole(row.role)) return false
      const roleId = features.has('custom_roles') ? row.custom_role_id : null
      const role = roleId === null ? undefined : (roles.get(roleId) ?? { name: '役職なし', capabilities: [] })
      const access = accessOf(row.role, role === undefined || roleId === null ? null : { id: roleId, ...role })
      return can(access, capability)
    })
    .map((row) => row.id)

  return getLineTargetsByMembers(organizationId, memberIds)
}

/** メンバーを指名して送信先を読む（出来事ごとの宛先指定に使う）。 */
export async function getLineTargetsByMembers(
  organizationId: string,
  memberIds: readonly string[],
): Promise<LineTarget[]> {
  if (memberIds.length === 0) return []

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('line_accounts')
    .select('id, line_user_id, status')
    .eq('organization_id', organizationId)
    .in('member_id', [...memberIds])

  if (error) throw new Error(`送信先を読めませんでした: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = targetRowSchema.parse(row)
    return { lineAccountId: parsed.id, lineUserId: parsed.line_user_id, status: parsed.status }
  })
}

/** 今月すでに送った通数（JST）。無料枠の判定に使う。 */
export async function countSentThisMonthForSystem(organizationId: string): Promise<number> {
  const supabase = createAdminClient()
  const { count, error } = await supabase
    .from('line_messages')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('status', 'sent')
    .gte('created_at', monthStartJstIso())

  if (error) throw new Error(`送信数を数えられませんでした: ${error.message}`)
  return count ?? 0
}

/**
 * 指定の期間に、指定の出来事の通知を 1 通でも送ったか（実績のお知らせを 1 日 1 回にするため）。
 */
export async function countSentEventsForSystem(
  organizationId: string,
  eventTypes: readonly string[],
  range: { from: string; to: string },
): Promise<number> {
  const supabase = createAdminClient()
  const { count, error } = await supabase
    .from('line_messages')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('status', 'sent')
    .in('event_type', [...eventTypes])
    .gte('created_at', range.from)
    .lt('created_at', range.to)

  if (error) throw new Error(`送信記録を確かめられませんでした: ${error.message}`)
  return count ?? 0
}

/** 1 通ぶんの結果を残す。送れなかったものも残す（無料枠の管理と原因調査のため）。 */
export async function recordLineMessage(input: {
  organizationId: string
  lineAccountId: string | null
  eventType: string
  body: string
  status: 'sent' | 'failed' | 'skipped'
  reason?: string | null
}): Promise<void> {
  const supabase = createAdminClient()
  const { error } = await supabase.rpc('record_line_message', {
    target_organization_id: input.organizationId,
    target_line_account_id: input.lineAccountId,
    target_event_type: input.eventType,
    target_body: input.body,
    target_status: input.status,
    target_reason: input.reason ?? null,
  })

  // 記録の失敗で業務を止めない。気づけるようにログだけ残す
  if (error) console.error('[line] 送信記録を残せませんでした', error.message)
}

/** 表示名。連携完了の返信に使う。 */
export async function getMemberDisplayName(
  organizationId: string,
  memberId: string,
): Promise<string> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('organization_members')
    .select('display_name, invited_email')
    .eq('organization_id', organizationId)
    .eq('id', memberId)
    .maybeSingle()

  if (error || data === null) return 'ご本人'

  const parsed = z
    .object({ display_name: z.string().nullable(), invited_email: z.string().nullable() })
    .parse(data)

  return parsed.display_name ?? parsed.invited_email ?? 'ご本人'
}

/**
 * その LINE がつながっているメンバー（同じ会社の中で。連携が生きているものだけ）（2026-11-01）。
 * LINE ログインで直接つなぐとき、別の人の LINE を黙って付け替えないために使う（link-direct.ts）。
 */
export async function findLinkedMembersByLineUser(organizationId: string, lineUserId: string): Promise<string[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('line_accounts')
    .select('member_id')
    .eq('organization_id', organizationId)
    .eq('line_user_id', lineUserId)
    .in('status', ['linked', 'blocked'])

  if (error) throw new Error(`LINE 連携の状態を読めませんでした: ${error.message}`)
  return (data ?? []).map((row) => z.object({ member_id: z.string() }).parse(row).member_id)
}
