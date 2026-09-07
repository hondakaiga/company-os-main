import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import { APPROVAL_ACTIONS, type ApprovalAction } from './domain/decision'

const approvalRowSchema = z.object({
  id: z.number(),
  target_id: z.string(),
  step_no: z.number(),
  approver_id: z.string(),
  action: z.enum(APPROVAL_ACTIONS),
  comment: z.string().nullable(),
  acted_at: z.string(),
})

export interface ApprovalRecord {
  id: number
  targetId: string
  stepNo: number
  approverId: string
  action: ApprovalAction
  comment: string | null
  actedAt: string
}

function toRecord(row: z.infer<typeof approvalRowSchema>): ApprovalRecord {
  return {
    id: row.id,
    targetId: row.target_id,
    stepNo: row.step_no,
    approverId: row.approver_id,
    action: row.action,
    comment: row.comment,
    actedAt: row.acted_at,
  }
}

const SELECT = 'id, target_id, step_no, approver_id, action, comment, acted_at'

/** 1 件の経費の承認履歴。古い順に返す。 */
export async function listApprovals(
  organizationId: string,
  expenseId: string,
): Promise<ApprovalRecord[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('approvals')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .eq('target_type', 'expense')
    .eq('target_id', expenseId)
    .order('acted_at', { ascending: true })

  if (error) throw new Error(`承認履歴の取得に失敗しました: ${error.message}`)

  return z.array(approvalRowSchema).parse(data ?? []).map(toRecord)
}

/** 複数の経費の承認履歴をまとめて取る（一覧で N+1 を避けるため）。 */
export async function listApprovalsFor(
  organizationId: string,
  expenseIds: readonly string[],
): Promise<Map<string, ApprovalRecord[]>> {
  if (expenseIds.length === 0) return new Map()

  const supabase = await createClient()

  const { data, error } = await supabase
    .from('approvals')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .eq('target_type', 'expense')
    .in('target_id', [...expenseIds])
    .order('acted_at', { ascending: true })

  if (error) throw new Error(`承認履歴の取得に失敗しました: ${error.message}`)

  const grouped = new Map<string, ApprovalRecord[]>()

  for (const row of z.array(approvalRowSchema).parse(data ?? [])) {
    const record = toRecord(row)
    const list = grouped.get(record.targetId) ?? []
    list.push(record)
    grouped.set(record.targetId, list)
  }

  return grouped
}
