'use server'

/**
 * 精算の実行と取消（Server Action）。
 *
 * 【判定は DB 関数に任せる】
 *   権限・対象の妥当性・二重精算は app.execute_settlement() が原子的に判定する。
 *   精算レコード・明細・経費のステータスを、片方だけ成功する状態を作らずに更新する。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { recordAudit } from '@/modules/audit/record'
import { notifyLine } from '@/modules/line/notify'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { requiredText, text } from '@/modules/shared/form-data'

import { describeSettlementReason, isSettlementReason } from './domain/settlement'

const SETTLEMENTS_PATH = '/settlements'
const EXPENSES_PATH = '/expenses'

const YEN = new Intl.NumberFormat('ja-JP')

const executeResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    settlement_id: z.string(),
    amount: z.number(),
    expense_count: z.number(),
    member_id: z.string(),
  }),
  z.object({ ok: z.literal(false), reason: z.string() }),
])

const reverseResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    settlement_id: z.string(),
    amount: z.number(),
    restored_expense_count: z.number(),
  }),
  z.object({ ok: z.literal(false), reason: z.string() }),
])

function toMessage(reason: string, fallback: string): string {
  return isSettlementReason(reason) ? describeSettlementReason(reason) : fallback
}

export async function executeSettlement(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'settlement.execute')

  const memberId = requiredText(formData, 'member_id')
  const expenseIds = formData
    .getAll('expense_id')
    .filter((value): value is string => typeof value === 'string')

  if (expenseIds.length === 0) {
    return failure('精算する経費を 1 件以上選んでください。')
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc('execute_settlement', {
    target_member_id: memberId,
    expense_ids: expenseIds,
    settlement_method: text(formData, 'method'),
    settlement_note: text(formData, 'note'),
  })

  if (error) throw new Error(`精算処理に失敗しました: ${error.message}`)

  const parsed = executeResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('精算処理の結果を解釈できませんでした')

  const result = parsed.data

  if (!result.ok) {
    return failure(toMessage(result.reason, '精算を実行できませんでした。'))
  }

  await recordAudit(context, {
    action: 'settlement.executed',
    targetType: 'settlement',
    targetId: result.settlement_id,
    after: {
      memberId: result.member_id,
      amount: result.amount,
      expenseCount: result.expense_count,
      expenseIds,
    },
  })

  const members = await listMembers(context.organizationId)
  const member = members.find((item) => item.id === result.member_id)
  const name = member?.displayName ?? member?.invitedEmail ?? '対象の社員'

  // LINE へ知らせる（精算された本人へ）
  await notifyLine({
    organizationId: context.organizationId,
    event: 'settlement_done',
    memberId: result.member_id,
    context: { amount: result.amount, path: EXPENSES_PATH },
  })

  revalidatePath(SETTLEMENTS_PATH)
  revalidatePath(EXPENSES_PATH)

  return success(
    `${name} の経費 ${result.expense_count} 件（${YEN.format(result.amount)} 円）を精算済みにしました。` +
      ' 実際の振込は別途行ってください。',
  )
}

export async function reverseSettlement(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'settlement.execute')

  const settlementId = requiredText(formData, 'settlement_id')
  const note = text(formData, 'note')

  if (note === null) {
    return failure('取消の理由を入力してください。', {
      note: '後から履歴を見たときに理由が分かるよう、必ず入力してください。',
    })
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc('reverse_settlement', {
    target_settlement_id: settlementId,
    reversal_note: note,
  })

  if (error) throw new Error(`精算の取消に失敗しました: ${error.message}`)

  const parsed = reverseResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('取消処理の結果を解釈できませんでした')

  const result = parsed.data

  if (!result.ok) {
    return failure(toMessage(result.reason, '精算を取り消せませんでした。'))
  }

  await recordAudit(context, {
    action: 'settlement.reversed',
    targetType: 'settlement',
    targetId: settlementId,
    after: { amount: -result.amount, restoredExpenseCount: result.restored_expense_count, note },
  })

  revalidatePath(SETTLEMENTS_PATH)
  revalidatePath(EXPENSES_PATH)

  return success(
    `精算（${YEN.format(result.amount)} 円）を取り消しました。` +
      ` 対象の経費 ${result.restored_expense_count} 件が未精算に戻り、精算し直せます。` +
      ' 元の精算記録は履歴として残ります。',
  )
}
