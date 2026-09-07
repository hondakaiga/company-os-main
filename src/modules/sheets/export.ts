/**
 * 経費一覧のスプレッドシートへの書き出し。
 *
 * 【一方向】
 *   Supabase → Sheets の方向にしか書かない（要件 8-3）。
 *   スプレッドシート側の編集は次回の書き出しで消える。
 *   これは仕様であり、正本データが Supabase 側にあることの表明でもある。
 *
 * 【OFF でも呼べる】
 *   連携が OFF・未設定でも例外にせず 'skipped' を返す。
 *   呼び出し側が連携の有無を気にしなくてよいようにする（要件 8-4）。
 */

import 'server-only'

import { z } from 'zod'

import { hasGoogleCredentials } from '@/lib/google/credentials'
import { replaceSheet } from '@/lib/google/sheets'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  EXPENSE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  TAX_RATE_LABELS,
  type ExpenseStatus,
  type PaymentMethod,
  type TaxRateType,
} from '@/modules/expenses/domain/expense'
import {
  checkSheetsReadiness,
  describeReadiness,
  type ReadinessReason,
} from '@/modules/integrations/domain/integration'
import { getIntegrationsForSystem } from '@/modules/integrations/repository'

import { buildExpenseSheetValues, type ExpenseSheetRow } from './domain/expense-sheet'

const expenseRowSchema = z.object({
  used_on: z.string().nullable(),
  payer_member_id: z.string().nullable(),
  payer_name_other: z.string().nullable(),
  payment_method: z.string(),
  category_id: z.string(),
  partner_id: z.string().nullable(),
  partner_name_raw: z.string().nullable(),
  amount: z.number(),
  tax_rate_type: z.string(),
  has_receipt: z.boolean(),
  status: z.string(),
  description: z.string(),
  note: z.string().nullable(),
  submitted_at: z.string().nullable(),
  approved_at: z.string().nullable(),
})

const EXPENSE_SELECT =
  'used_on, payer_member_id, payer_name_other, payment_method, category_id, partner_id, partner_name_raw, amount, tax_rate_type, has_receipt, status, description, note, submitted_at, approved_at'

export type SheetSyncResult =
  | { status: 'synced'; rows: number }
  | { status: 'skipped'; reason: ReadinessReason; message: string }
  | { status: 'failed'; message: string }

/** 書き出す件数の上限。1 回の書き込みが大きくなりすぎないようにする。 */
const MAX_ROWS = 5000

export async function syncExpensesToSheet(organizationId: string): Promise<SheetSyncResult> {
  const integrations = await getIntegrationsForSystem(organizationId)
  const sheets = integrations.google_sheets

  const readiness = checkSheetsReadiness({
    isEnabled: sheets.isEnabled,
    hasCredentials: hasGoogleCredentials(),
    config: sheets.config,
  })

  if (!readiness.ready) {
    return {
      status: 'skipped',
      reason: readiness.reason,
      message: describeReadiness(readiness.reason),
    }
  }

  const spreadsheetId = sheets.config.spreadsheet_id
  if (spreadsheetId === null) {
    return {
      status: 'skipped',
      reason: 'missing_spreadsheet',
      message: describeReadiness('missing_spreadsheet'),
    }
  }

  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('expenses')
    .select(EXPENSE_SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .neq('status', 'draft')
    .order('used_on', { ascending: false })
    .limit(MAX_ROWS)

  if (error) return { status: 'failed', message: `経費の取得に失敗しました: ${error.message}` }

  const expenses = z.array(expenseRowSchema).parse(data ?? [])

  const [{ data: members }, { data: categories }, { data: partners }] = await Promise.all([
    supabase
      .from('organization_members')
      .select('id, display_name, invited_email')
      .eq('organization_id', organizationId),
    supabase.from('expense_categories').select('id, name').eq('organization_id', organizationId),
    supabase.from('partners').select('id, name').eq('organization_id', organizationId),
  ])

  const memberName = new Map(
    (members ?? []).map((member) => [member.id, member.display_name ?? member.invited_email]),
  )
  const categoryName = new Map((categories ?? []).map((category) => [category.id, category.name]))
  const partnerName = new Map((partners ?? []).map((partner) => [partner.id, partner.name]))

  const rows: ExpenseSheetRow[] = expenses.map((expense) => ({
    usedOn: expense.used_on,
    payerName:
      expense.payer_member_id !== null
        ? (memberName.get(expense.payer_member_id) ?? '不明')
        : (expense.payer_name_other ?? ''),
    paymentMethodLabel:
      PAYMENT_METHOD_LABELS[expense.payment_method as PaymentMethod] ?? expense.payment_method,
    categoryName: categoryName.get(expense.category_id) ?? '不明',
    partnerName:
      expense.partner_id !== null
        ? (partnerName.get(expense.partner_id) ?? expense.partner_name_raw)
        : expense.partner_name_raw,
    amount: expense.amount,
    taxRateLabel: TAX_RATE_LABELS[expense.tax_rate_type as TaxRateType] ?? expense.tax_rate_type,
    hasReceipt: expense.has_receipt,
    statusLabel: EXPENSE_STATUS_LABELS[expense.status as ExpenseStatus] ?? expense.status,
    description: expense.description,
    note: expense.note,
    submittedAt: expense.submitted_at,
    approvedAt: expense.approved_at,
  }))

  try {
    const written = await replaceSheet({
      spreadsheetId,
      sheetName: sheets.config.sheet_name,
      values: buildExpenseSheetValues(rows),
    })

    // ヘッダ行を除いた件数を返す
    return { status: 'synced', rows: Math.max(written.rows - 1, 0) }
  } catch (cause) {
    return {
      status: 'failed',
      message: cause instanceof Error ? cause.message : '不明なエラー',
    }
  }
}
