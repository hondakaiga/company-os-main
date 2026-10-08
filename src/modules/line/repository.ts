/**
 * LINE 連携の読み書き（ログイン中の利用者として）。
 *
 * 書き込みは DB 関数（app.*）を経由する。直接の INSERT / UPDATE は権限を与えていない。
 * 読み取りは RLS に任せる。本人は自分の行、admin 以上は全員分が見える。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

export type LineAccountStatus = 'pending' | 'linked' | 'unlinked' | 'blocked'

const statusSchema = z.enum(['pending', 'linked', 'unlinked', 'blocked'])

const accountRowSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  display_name: z.string().nullable(),
  status: statusSchema,
  link_code: z.string().nullable(),
  link_code_expires_at: z.string().nullable(),
  linked_at: z.string().nullable(),
})

export interface LineAccount {
  id: string
  memberId: string
  displayName: string | null
  status: LineAccountStatus
  linkCode: string | null
  linkCodeExpiresAt: string | null
  linkedAt: string | null
}

const COLUMNS = 'id, member_id, display_name, status, link_code, link_code_expires_at, linked_at'

function toAccount(row: z.infer<typeof accountRowSchema>): LineAccount {
  return {
    id: row.id,
    memberId: row.member_id,
    displayName: row.display_name,
    status: row.status,
    linkCode: row.link_code,
    linkCodeExpiresAt: row.link_code_expires_at,
    linkedAt: row.linked_at,
  }
}

/** 自分の連携状態。まだ一度も連携していなければ null。 */
export async function getMyLineAccount(
  organizationId: string,
  memberId: string,
): Promise<LineAccount | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('line_accounts')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .maybeSingle()

  if (error) throw new Error(`LINE 連携の状態を読めませんでした: ${error.message}`)
  if (data === null) return null

  return toAccount(accountRowSchema.parse(data))
}

/** 全員の連携状態（admin 以上。RLS で絞られる）。 */
export async function listLineAccounts(organizationId: string): Promise<LineAccount[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('line_accounts')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .order('linked_at', { ascending: false, nullsFirst: false })

  if (error) throw new Error(`LINE 連携の一覧を読めませんでした: ${error.message}`)
  return (data ?? []).map((row) => toAccount(accountRowSchema.parse(row)))
}

export interface LineRpcResult {
  ok: boolean
  reason?: string
  code?: string
  expires_in_minutes?: number
}

const rpcResultSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
  code: z.string().optional(),
  expires_in_minutes: z.number().optional(),
})

/** 自分の連携コードを出す。 */
export async function issueLinkCode(organizationId: string): Promise<LineRpcResult> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('issue_line_link_code', {
    target_organization_id: organizationId,
  })

  if (error) throw new Error(`連携コードを発行できませんでした: ${error.message}`)
  return rpcResultSchema.parse(data)
}

/** 連携を解除する（本人、または admin 以上が他人の分を）。 */
export async function unlinkLineAccount(memberId: string): Promise<LineRpcResult> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('unlink_line_account', {
    target_member_id: memberId,
  })

  if (error) throw new Error(`連携を解除できませんでした: ${error.message}`)
  return rpcResultSchema.parse(data)
}

/** 今月の送信数（admin 以上。無料枠の表示に使う）。 */
export async function countSentThisMonth(organizationId: string): Promise<number> {
  const supabase = await createClient()
  const startOfMonth = monthStartJstIso()

  const { count, error } = await supabase
    .from('line_messages')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('status', 'sent')
    .gte('created_at', startOfMonth)

  if (error) throw new Error(`送信数を数えられませんでした: ${error.message}`)
  return count ?? 0
}

/**
 * JST の「今月 1 日 0 時」を UTC の ISO 文字列で返す。
 *
 * サーバーの時計は UTC なので、そのまま date_trunc すると月初が 9 時間ずれる。
 * 月初の 9 時間に送った分が前月に数えられると、上限の判定が狂う。
 */
export function monthStartJstIso(now: Date = new Date()): string {
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000)
  const year = jst.getUTCFullYear()
  const month = jst.getUTCMonth()
  // JST の月初 0 時 = UTC の前月末日 15 時
  return new Date(Date.UTC(year, month, 1, 0, 0, 0) - 9 * 60 * 60 * 1000).toISOString()
}
