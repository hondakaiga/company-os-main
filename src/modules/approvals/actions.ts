'use server'

/**
 * 経費の承認・差戻し・却下（Server Action）。
 *
 * 【判定は DB 関数に任せる】
 *   権限・状態・自己承認・同時実行の判定は app.decide_expense() が
 *   原子的に行う。アプリ側で先に判定しても、DB に届くまでに状態が変わりうる。
 *
 *   ここでの役割は「呼び出して、結果を利用者に伝わる言葉にして、監査ログを残す」こと。
 *
 * 【RLS のクライアントで呼ぶ】
 *   関数の中で auth.uid() から承認者を特定する。
 *   service_role で呼ぶと auth.uid() が null になり、承認者を確定できない。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { recordAudit, type AuditAction } from '@/modules/audit/record'
import { requireMember } from '@/modules/auth/context'
import { EXPENSE_STATUS_LABELS, type ExpenseStatus } from '@/modules/expenses/domain/expense'
import { notifyLine } from '@/modules/line/notify'
import { listMembers } from '@/modules/members/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { requiredText, text } from '@/modules/shared/form-data'

import {
  describeDecisionReason,
  describeDecisionSuccess,
  isApprovalAction,
  isDecisionReason,
  type ApprovalAction,
} from './domain/decision'

const APPROVALS_PATH = '/approvals'
const EXPENSES_PATH = '/expenses'

const decisionResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    expense_id: z.string(),
    status: z.string(),
    amount: z.number(),
    payer_member_id: z.string().nullable(),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.string(),
    current_status: z.string().optional(),
  }),
])

const AUDIT_ACTION_BY_DECISION: Record<ApprovalAction, AuditAction> = {
  approved: 'expense.approved',
  returned: 'expense.returned',
  rejected: 'expense.rejected',
}

export async function decideExpense(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()

  const expenseId = requiredText(formData, 'expense_id')
  const decision = requiredText(formData, 'decision')
  const comment = text(formData, 'comment')

  if (!isApprovalAction(decision)) return failure('操作を選択してください。')

  // 差戻しのコメント必須は DB でも判定するが、
  // 往復する前に画面で伝えられるならそのほうが早い。
  if (decision === 'returned' && comment === null) {
    return failure('差戻しにはコメントが必要です。何を直せばよいかを書いてください。', {
      comment: '差戻しの理由を入力してください。',
    })
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc('decide_expense', {
    target_expense_id: expenseId,
    decision,
    decision_comment: comment,
  })

  if (error) {
    throw new Error(`承認処理に失敗しました: ${error.message}`)
  }

  const parsed = decisionResultSchema.safeParse(data)
  if (!parsed.success) {
    throw new Error('承認処理の結果を解釈できませんでした')
  }

  const result = parsed.data

  if (!result.ok) {
    const reason = result.reason
    const currentStatus = result.current_status

    const message = isDecisionReason(reason)
      ? describeDecisionReason(
          reason,
          currentStatus !== undefined
            ? EXPENSE_STATUS_LABELS[currentStatus as ExpenseStatus]
            : undefined,
        )
      : '承認処理を実行できませんでした。'

    return failure(message)
  }

  // 監査ログ（要件 10-1：経費の承認 / 差戻し / 却下は必ず記録する）
  await recordAudit(context, {
    action: AUDIT_ACTION_BY_DECISION[decision],
    targetType: 'expense',
    targetId: expenseId,
    after: {
      status: result.status,
      amount: result.amount,
      comment,
    },
  })

  const members = await listMembers(context.organizationId)
  const payer = members.find((member) => member.id === result.payer_member_id)
  const payerName = payer?.displayName ?? payer?.invitedEmail ?? '申請者'

  // LINE へ知らせる（申請した本人へ）。
  // 却下に対応する出来事は用意していない。却下は理由の説明が要るため、
  // 1 行の通知で済ませるべきではないと判断した。
  if (decision === 'approved' || decision === 'returned') {
    await notifyLine({
      organizationId: context.organizationId,
      event: decision === 'approved' ? 'expense_approved' : 'expense_returned',
      memberId: result.payer_member_id ?? undefined,
      context: { amount: result.amount, path: `${EXPENSES_PATH}/${expenseId}` },
    })
  }

  revalidatePath(APPROVALS_PATH)
  revalidatePath(EXPENSES_PATH)
  revalidatePath(`${EXPENSES_PATH}/${expenseId}`)

  return success(describeDecisionSuccess(decision, result.amount, payerName))
}
