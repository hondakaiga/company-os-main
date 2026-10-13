import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

const settlementRowSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  amount: z.number(),
  settled_at: z.string(),
  settled_by: z.string(),
  method: z.string().nullable(),
  note: z.string().nullable(),
  reversal_of_settlement_id: z.string().nullable(),
})

export interface Settlement {
  id: string
  memberId: string
  amount: number
  settledAt: string
  settledBy: string
  method: string | null
  note: string | null
  reversalOfSettlementId: string | null
}

const SELECT =
  'id, member_id, amount, settled_at, settled_by, method, note, reversal_of_settlement_id'

function toSettlement(row: z.infer<typeof settlementRowSchema>): Settlement {
  return {
    id: row.id,
    memberId: row.member_id,
    amount: row.amount,
    settledAt: row.settled_at,
    settledBy: row.settled_by,
    method: row.method,
    note: row.note,
    reversalOfSettlementId: row.reversal_of_settlement_id,
  }
}

export async function listSettlements(
  organizationId: string,
  filter: {
    memberId?: string
    /** 精算した日時で絞る（from 以上・before 未満）。履歴を月ごとに出すため */
    settledFrom?: string
    settledBefore?: string
    limit?: number
  } = {},
): Promise<Settlement[]> {
  const supabase = await createClient()

  let query = supabase
    .from('settlements')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .order('settled_at', { ascending: false })
    .limit(filter.limit ?? 100)

  if (filter.memberId !== undefined) query = query.eq('member_id', filter.memberId)
  if (filter.settledFrom !== undefined) query = query.gte('settled_at', filter.settledFrom)
  if (filter.settledBefore !== undefined) query = query.lt('settled_at', filter.settledBefore)

  const { data, error } = await query

  if (error) throw new Error(`精算履歴の取得に失敗しました: ${error.message}`)

  return z.array(settlementRowSchema).parse(data ?? []).map(toSettlement)
}

const unsettledRowSchema = z.object({
  member_id: z.string().nullable(),
  expense_count: z.number().nullable(),
  unsettled_amount: z.number().nullable(),
  oldest_used_on: z.string().nullable(),
})

export interface UnsettledByMember {
  memberId: string
  expenseCount: number
  unsettledAmount: number
  oldestUsedOn: string | null
}

/** 社員別の未精算額（要件 5-6）。金額の大きい順に返す。 */
export async function listUnsettledByMember(
  organizationId: string,
): Promise<UnsettledByMember[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('v_unsettled_by_member')
    .select('member_id, expense_count, unsettled_amount, oldest_used_on')
    .eq('organization_id', organizationId)

  if (error) throw new Error(`未精算額の取得に失敗しました: ${error.message}`)

  return z
    .array(unsettledRowSchema)
    .parse(data ?? [])
    .filter((row): row is typeof row & { member_id: string } => row.member_id !== null)
    .map((row) => ({
      memberId: row.member_id,
      expenseCount: row.expense_count ?? 0,
      unsettledAmount: row.unsettled_amount ?? 0,
      oldestUsedOn: row.oldest_used_on,
    }))
    .sort((a, b) => b.unsettledAmount - a.unsettledAmount)
}

const itemRowSchema = z.object({ settlement_id: z.string(), expense_id: z.string(), amount: z.number() })

/** 精算に含まれる経費の一覧（履歴の追跡用）。 */
export async function listSettlementItems(
  organizationId: string,
  settlementIds: readonly string[],
): Promise<Map<string, Array<{ expenseId: string; amount: number }>>> {
  if (settlementIds.length === 0) return new Map()

  const supabase = await createClient()

  const { data, error } = await supabase
    .from('settlement_items')
    .select('settlement_id, expense_id, amount')
    .eq('organization_id', organizationId)
    .in('settlement_id', [...settlementIds])

  if (error) throw new Error(`精算明細の取得に失敗しました: ${error.message}`)

  const grouped = new Map<string, Array<{ expenseId: string; amount: number }>>()

  for (const row of z.array(itemRowSchema).parse(data ?? [])) {
    const list = grouped.get(row.settlement_id) ?? []
    list.push({ expenseId: row.expense_id, amount: row.amount })
    grouped.set(row.settlement_id, list)
  }

  return grouped
}
