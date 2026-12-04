/**
 * 希望休の読み書き（050・ADR 0037。Vertex の 049・ADR 0035）。書き込みは DB の関数だけ（締め切り・重複・承認の反映を DB で確かめる）。
 * 読むのは RLS のとおり: 本人の分と、「希望休に対応する」人には全員分。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import type { LeaveStatus } from './domain/leave'

const rowSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  leave_date: z.string(),
  batch_id: z.string(),
  reason: z.string().nullable(),
  status: z.enum(['pending', 'approved', 'rejected']),
  decided_by: z.string().nullable(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  created_at: z.string(),
  sheet_status: z.enum(['written', 'conflict', 'failed']).nullable(),
  sheet_note: z.string().nullable(),
  sheet_checked_at: z.string().nullable(),
})

export interface LeaveRequest {
  id: string
  memberId: string
  leaveDate: string
  batchId: string
  reason: string | null
  status: LeaveStatus
  decidedBy: string | null
  decidedAt: string | null
  decisionNote: string | null
  createdAt: string
  /** スプレッドシートへの書き込みの結果（051）。null はまだ書いていない・連携なし */
  sheetStatus: LeaveSheetStatus | null
  sheetNote: string | null
  sheetCheckedAt: string | null
}

export type LeaveSheetStatus = 'written' | 'conflict' | 'failed'

const COLUMNS =
  'id, member_id, leave_date, batch_id, reason, status, decided_by, decided_at, decision_note, created_at, sheet_status, sheet_note, sheet_checked_at'

function toLeave(row: z.infer<typeof rowSchema>): LeaveRequest {
  return {
    id: row.id,
    memberId: row.member_id,
    leaveDate: row.leave_date,
    batchId: row.batch_id,
    reason: row.reason,
    status: row.status,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
    sheetStatus: row.sheet_status,
    sheetNote: row.sheet_note,
    sheetCheckedAt: row.sheet_checked_at,
  }
}

/** 本人の希望休（新しい日付から）。 */
export async function listMyLeaveRequests(organizationId: string, memberId: string): Promise<LeaveRequest[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('performance_leave_requests')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .order('leave_date', { ascending: false })
    .limit(200)
  if (error) throw new Error(`希望休の取得に失敗しました: ${error.message}`)
  return z.array(rowSchema).parse(data ?? []).map(toLeave)
}

/**
 * 対応する人が見る一覧。
 *   pending … 未対応（日付の早い順。急ぐものが上）
 *   decided … 対応済み（対応した新しい順。最近 300 件）
 */
export async function listLeaveRequests(
  organizationId: string,
  kind: 'pending' | 'decided',
): Promise<LeaveRequest[]> {
  const supabase = await createClient()
  let query = supabase.from('performance_leave_requests').select(COLUMNS).eq('organization_id', organizationId)
  query =
    kind === 'pending'
      ? query.eq('status', 'pending').order('leave_date', { ascending: true }).limit(500)
      : query.neq('status', 'pending').order('decided_at', { ascending: false }).limit(300)
  const { data, error } = await query
  if (error) throw new Error(`希望休の取得に失敗しました: ${error.message}`)
  return z.array(rowSchema).parse(data ?? []).map(toLeave)
}

/** 1 件（RLS のとおり。見えなければ null）。 */
export async function getLeaveRequest(organizationId: string, requestId: string): Promise<LeaveRequest | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('performance_leave_requests')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', requestId)
    .maybeSingle()
  if (error) throw new Error(`希望休の取得に失敗しました: ${error.message}`)
  return data === null ? null : toLeave(rowSchema.parse(data))
}

/** 未対応の件数（メニューや画面の見出しに出す）。 */
export async function countPendingLeaveRequests(organizationId: string): Promise<number> {
  const supabase = await createClient()
  const { count, error } = await supabase
    .from('performance_leave_requests')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('status', 'pending')
  if (error) throw new Error(`希望休の件数の取得に失敗しました: ${error.message}`)
  return count ?? 0
}

const rpcSchema = z
  .object({
    ok: z.boolean(),
    reason: z.string().optional(),
    added: z.number().optional(),
    skipped: z.array(z.string()).optional(),
    date: z.string().optional(),
    deadline: z.string().optional(),
  })
  .passthrough()

export type LeaveRpcResult = z.infer<typeof rpcSchema>

export async function submitLeaveRequest(input: {
  organizationId: string
  dates: string[]
  reason: string | null
}): Promise<LeaveRpcResult> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('submit_leave_request', {
    target_organization_id: input.organizationId,
    target_dates: input.dates,
    target_reason: input.reason ?? '',
  })
  if (error) throw new Error(`希望休の申請に失敗しました: ${error.message}`)
  return rpcSchema.parse(data)
}

export async function decideLeaveRequest(input: {
  requestId: string
  approve: boolean
  note: string | null
}): Promise<LeaveRpcResult> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('decide_leave_request', {
    target_request_id: input.requestId,
    target_approve: input.approve,
    target_note: input.note ?? '',
  })
  if (error) throw new Error(`希望休の対応に失敗しました: ${error.message}`)
  return rpcSchema.parse(data)
}

/** スプレッドシートへの書き込みの結果を残す（051）。「希望休に対応する」の人・承認済みの申請だけ。 */
export async function recordLeaveSheetResult(input: {
  requestId: string
  status: LeaveSheetStatus
  note: string
}): Promise<LeaveRpcResult> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('record_leave_sheet_result', {
    target_request_id: input.requestId,
    target_status: input.status,
    target_note: input.note,
  })
  if (error) throw new Error(`スプレッドシートへの書き込みの記録に失敗しました: ${error.message}`)
  return rpcSchema.parse(data)
}
