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

import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { recordAudit, type AuditAction } from '@/modules/audit/record'
import { requireMember } from '@/modules/auth/context'
import { EXPENSE_STATUS_LABELS, type ExpenseStatus } from '@/modules/expenses/domain/expense'
import { notifyLine } from '@/modules/line/notify'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { requiredText, text } from '@/modules/shared/form-data'
import { listCategories } from '@/modules/expenses/categories/repository'
import { getExpense, listExpenses, updatePendingExpenseCategory } from '@/modules/expenses/repository'
import { can } from '@/modules/auth/domain/roles'

import {
  describeBulkResult,
  MAX_BULK_APPROVALS,
  pickBulkTransportApprovals,
  summarizeByPayer,
} from './domain/bulk'

import { categoryChangeBlock, describeCategoryChangeBlock } from './domain/category-change'

import {
  describeDecisionReason,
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

type DecisionResult = z.infer<typeof decisionResultSchema>

/** app.decide_expense() を呼んで結果を読む。判定はすべて DB 関数が行う。 */
async function callDecideExpense(
  expenseId: string,
  decision: ApprovalAction,
  comment: string | null,
): Promise<DecisionResult> {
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
  return parsed.data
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

  const result = await callDecideExpense(expenseId, decision, comment)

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

  // LINE へ知らせる（申請した本人へ）。
  // 却下に対応する出来事は用意していない。却下は理由の説明が要るため、
  // 1 行の通知で済ませるべきではないと判断した。
  if (decision === 'approved' || decision === 'returned') {
    // 送り終わるのを待たずに画面へ返す（通知は応答の後に送る。失敗しても例外は出ない）
    after(() =>
      notifyLine({
        organizationId: context.organizationId,
        event: decision === 'approved' ? 'expense_approved' : 'expense_returned',
        memberId: result.payer_member_id ?? undefined,
        context: { amount: result.amount, path: `${EXPENSES_PATH}/${expenseId}` },
      }),
    )
  }

  revalidatePath(APPROVALS_PATH)
  revalidatePath(EXPENSES_PATH)
  revalidatePath(`${EXPENSES_PATH}/${expenseId}`)

  // 結果は承認待ちの一覧の上に出し、そのまま次の 1 件へ進めるようにする（2026-11-01）。
  // 以前はフォームの中に出していたため、処理した経費が一覧から消えるのと一緒に結果も消えていた。
  // 詳細画面から処理したときも、承認待ちの一覧へ戻す（次の 1 件を探しに戻らなくて済む）
  redirect(`${APPROVALS_PATH}?decided=${expenseId}&as=${decision}`)
}

/**
 * 承認待ちの交通費をまとめて承認する。
 *
 * - 承認するのは「画面に出ていた交通費」のうち、いまも承認待ちのものだけ（domain/bulk.ts）
 * - 1 件ずつ app.decide_expense() を呼ぶ。権限・自己承認・同時実行の判定は 1 件ずつと同じ
 * - 一部が失敗しても、承認できた分は戻さない（1 件ずつ承認したのと同じ結果にする）
 * - 監査ログは 1 件ずつ残す（要件 10-1）。まとめて承認したことも記録する
 * - LINE は立替者ごとに 1 通にまとめる（件数ぶん送ると無料枠を使い切る）
 */
export async function approveTransportBulk(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!can(context.access, 'expense.approve')) return failure('経費を承認できるのは、オーナー（または役職で承認を任された人）です。')

  const requestedIds = formData
    .getAll('expense_id')
    .filter((value): value is string => typeof value === 'string' && value !== '')
  if (requestedIds.length === 0) return failure('承認する交通費がありません。')
  if (requestedIds.length > MAX_BULK_APPROVALS) {
    return failure(`一度に承認できるのは ${MAX_BULK_APPROVALS} 件までです。`)
  }

  const pending = await listExpenses(context.organizationId, {
    status: 'submitted',
    limit: 1000,
  })
  const targets = pickBulkTransportApprovals(
    pending,
    requestedIds,
    context.memberId,
    context.settings.allow_self_approval,
  )

  const approved: typeof targets = []
  let failed = 0

  // 同時に投げすぎない（DB の接続を占有しない）よう、10 件ずつ処理する
  const CHUNK = 10
  for (let start = 0; start < targets.length; start += CHUNK) {
    const chunk = targets.slice(start, start + CHUNK)
    const results = await Promise.all(
      chunk.map(async (expense) => {
        try {
          return { expense, result: await callDecideExpense(expense.id, 'approved', null) }
        } catch (cause) {
          console.error('[approvals] まとめて承認の 1 件に失敗しました', expense.id, cause)
          return { expense, result: null }
        }
      }),
    )
    for (const { expense, result } of results) {
      if (result === null || !result.ok) {
        failed += 1
        continue
      }
      approved.push(expense)
      await recordAudit(context, {
        action: 'expense.approved',
        targetType: 'expense',
        targetId: expense.id,
        after: { status: result.status, amount: result.amount, comment: null, bulk: 'transport' },
      })
    }
  }

  for (const payer of summarizeByPayer(approved)) {
    const memberId = payer.payerMemberId
    if (memberId === null) continue
    // 送り終わるのを待たずに画面へ返す（通知は応答の後に送る。失敗しても例外は出ない）
    after(() =>
      notifyLine({
        organizationId: context.organizationId,
        event: 'expense_approved',
        memberId,
        context: { amount: payer.amount, path: `${EXPENSES_PATH}/transport` },
      }),
    )
  }

  revalidatePath(APPROVALS_PATH)
  revalidatePath(EXPENSES_PATH)
  revalidatePath(`${EXPENSES_PATH}/transport`)

  const outcome = {
    approved: approved.length,
    approvedAmount: approved.reduce((sum, expense) => sum + expense.amount, 0),
    failed: failed + (requestedIds.length - targets.length),
  }
  if (outcome.approved === 0) return failure(describeBulkResult(outcome))
  // 承認した分は一覧から消え、まとめて承認の欄も消える。結果は一覧の上に出す（2026-11-01）
  redirect(
    `${APPROVALS_PATH}?bulk=${outcome.approved}&amount=${outcome.approvedAmount}&failed=${outcome.failed}`,
  )
}

/**
 * 承認待ちの経費の勘定科目（用途）を、承認する人が直す（2026-12-03 利用者の要望）。
 *
 * 「わからない」で申請された経費を、差し戻さずに承認する側で「旅費交通費」などに直せるようにする。
 * 直した記録は監査ログに残す（誰が・いつ・何から何へ）。本人への通知は送らない
 * （経費の詳細と監査ログで分かる。通知を増やすと LINE の月の上限を早く使い切る）。
 */
export async function changeExpenseCategory(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()

  const expenseId = requiredText(formData, 'expense_id')
  const categoryId = text(formData, 'category_id')
  if (categoryId === null) {
    return failure('勘定科目を選んでください。', { category_id: '勘定科目を選んでください。' })
  }

  const expense = await getExpense(context.organizationId, expenseId)
  if (expense === null) return failure('対象の経費が見つかりません。')

  const block = categoryChangeBlock({
    canApprove: can(context.access, 'expense.approve'),
    status: expense.status,
    isTransport: expense.isTransport,
    isSelf: expense.payerMemberId === context.memberId,
    allowSelfApproval: context.settings.allow_self_approval,
  })
  if (block !== null) return failure(describeCategoryChangeBlock(block))

  const categories = await listCategories(context.organizationId)
  const category = categories.find((item) => item.id === categoryId)
  if (category === undefined || !category.isActive) {
    return failure('選んだ勘定科目は使えません。一覧から選び直してください。', {
      category_id: '有効な勘定科目を選んでください。',
    })
  }

  if (category.id === expense.categoryId) {
    return success(`勘定科目は「${category.name}」のままです。`)
  }

  const updated = await updatePendingExpenseCategory(
    context.organizationId,
    expense.id,
    context.userId,
    category.id,
  )
  if (!updated) return failure(describeCategoryChangeBlock('not_pending'))

  const before = categories.find((item) => item.id === expense.categoryId)
  await recordAudit(context, {
    action: 'expense.category_changed',
    targetType: 'expense',
    targetId: expense.id,
    before: { categoryId: expense.categoryId, categoryName: before?.name ?? null },
    after: { categoryId: category.id, categoryName: category.name },
  })

  revalidatePath(APPROVALS_PATH)
  revalidatePath(`${EXPENSES_PATH}/${expense.id}`)

  return success(`勘定科目を「${before?.name ?? '—'}」から「${category.name}」に直しました。`)
}
