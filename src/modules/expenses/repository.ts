import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import {
  EXPENSE_STATUSES,
  PAYMENT_METHODS,
  TAX_RATE_TYPES,
  type ExpenseStatus,
  type PaymentMethod,
  type TaxRateType,
} from './domain/expense'

const expenseRowSchema = z.object({
  id: z.string(),
  payer_member_id: z.string().nullable(),
  payer_name_other: z.string().nullable(),
  used_on: z.string().nullable(),
  category_id: z.string(),
  amount: z.number(),
  tax_rate_type: z.enum(TAX_RATE_TYPES),
  payment_method: z.enum(PAYMENT_METHODS),
  description: z.string(),
  partner_id: z.string().nullable(),
  partner_name_raw: z.string().nullable(),
  has_receipt: z.boolean(),
  note: z.string().nullable(),
  status: z.enum(EXPENSE_STATUSES),
  submitted_at: z.string().nullable(),
  approved_at: z.string().nullable(),
  settlement_id: z.string().nullable(),
  created_at: z.string(),
  created_by: z.string().nullable(),
})

export interface Expense {
  id: string
  payerMemberId: string | null
  payerNameOther: string | null
  usedOn: string | null
  categoryId: string
  amount: number
  taxRateType: TaxRateType
  paymentMethod: PaymentMethod
  description: string
  partnerId: string | null
  partnerNameRaw: string | null
  hasReceipt: boolean
  note: string | null
  status: ExpenseStatus
  submittedAt: string | null
  approvedAt: string | null
  settlementId: string | null
  createdAt: string
  createdBy: string | null
}

const SELECT =
  'id, payer_member_id, payer_name_other, used_on, category_id, amount, tax_rate_type,' +
  ' payment_method, description, partner_id, partner_name_raw, has_receipt, note, status,' +
  ' submitted_at, approved_at, settlement_id, created_at, created_by'

function toExpense(row: z.infer<typeof expenseRowSchema>): Expense {
  return {
    id: row.id,
    payerMemberId: row.payer_member_id,
    payerNameOther: row.payer_name_other,
    usedOn: row.used_on,
    categoryId: row.category_id,
    amount: row.amount,
    taxRateType: row.tax_rate_type,
    paymentMethod: row.payment_method,
    description: row.description,
    partnerId: row.partner_id,
    partnerNameRaw: row.partner_name_raw,
    hasReceipt: row.has_receipt,
    note: row.note,
    status: row.status,
    submittedAt: row.submitted_at,
    approvedAt: row.approved_at,
    settlementId: row.settlement_id,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }
}

export interface ListExpensesFilter {
  /** 自分が立て替えた分だけに絞る。 */
  payerMemberId?: string
  status?: ExpenseStatus
  limit?: number
}

export async function listExpenses(
  organizationId: string,
  filter: ListExpensesFilter = {},
): Promise<Expense[]> {
  const supabase = await createClient()

  let query = supabase
    .from('expenses')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(filter.limit ?? 100)

  if (filter.payerMemberId !== undefined) query = query.eq('payer_member_id', filter.payerMemberId)
  if (filter.status !== undefined) query = query.eq('status', filter.status)

  const { data, error } = await query

  if (error) throw new Error(`経費の取得に失敗しました: ${error.message}`)

  return z.array(expenseRowSchema).parse(data ?? []).map(toExpense)
}

export async function getExpense(organizationId: string, expenseId: string): Promise<Expense | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expenses')
    .select(SELECT)
    .eq('id', expenseId)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) throw new Error(`経費の取得に失敗しました: ${error.message}`)
  if (data === null) return null

  return toExpense(expenseRowSchema.parse(data))
}

export interface InsertExpenseInput {
  organizationId: string
  createdBy: string
  payerMemberId: string | null
  payerNameOther: string | null
  usedOn: string | null
  categoryId: string
  amount: number
  taxRateType: TaxRateType
  paymentMethod: PaymentMethod
  description: string
  partnerId: string | null
  partnerNameRaw: string | null
  hasReceipt: boolean
  note: string | null
  status: ExpenseStatus
  submittedAt: string | null
}

export async function insertExpense(input: InsertExpenseInput): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expenses')
    .insert({
      organization_id: input.organizationId,
      payer_member_id: input.payerMemberId,
      payer_name_other: input.payerNameOther,
      used_on: input.usedOn,
      category_id: input.categoryId,
      amount: input.amount,
      tax_rate_type: input.taxRateType,
      payment_method: input.paymentMethod,
      description: input.description,
      partner_id: input.partnerId,
      partner_name_raw: input.partnerNameRaw,
      has_receipt: input.hasReceipt,
      note: input.note,
      status: input.status,
      submitted_at: input.submittedAt,
      created_by: input.createdBy,
      updated_by: input.createdBy,
    })
    .select('id')
    .single()

  if (error) throw new Error(`経費の登録に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updateExpense(
  organizationId: string,
  expenseId: string,
  updatedBy: string,
  patch: Partial<Omit<InsertExpenseInput, 'organizationId' | 'createdBy'>>,
): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase
    .from('expenses')
    .update({
      ...(patch.payerMemberId !== undefined ? { payer_member_id: patch.payerMemberId } : {}),
      ...(patch.payerNameOther !== undefined ? { payer_name_other: patch.payerNameOther } : {}),
      ...(patch.usedOn !== undefined ? { used_on: patch.usedOn } : {}),
      ...(patch.categoryId !== undefined ? { category_id: patch.categoryId } : {}),
      ...(patch.amount !== undefined ? { amount: patch.amount } : {}),
      ...(patch.taxRateType !== undefined ? { tax_rate_type: patch.taxRateType } : {}),
      ...(patch.paymentMethod !== undefined ? { payment_method: patch.paymentMethod } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.partnerId !== undefined ? { partner_id: patch.partnerId } : {}),
      ...(patch.partnerNameRaw !== undefined ? { partner_name_raw: patch.partnerNameRaw } : {}),
      ...(patch.hasReceipt !== undefined ? { has_receipt: patch.hasReceipt } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.submittedAt !== undefined ? { submitted_at: patch.submittedAt } : {}),
      updated_by: updatedBy,
    })
    .eq('id', expenseId)
    .eq('organization_id', organizationId)

  if (error) throw new Error(`経費の更新に失敗しました: ${error.message}`)
}

// ---------------------------------------------------------------------------
// 領収書
// ---------------------------------------------------------------------------

const receiptRowSchema = z.object({
  id: z.string(),
  expense_id: z.string(),
  file_id: z.string(),
  thumbnail_file_id: z.string().nullable(),
  sort_order: z.number(),
})

export interface Receipt {
  id: string
  expenseId: string
  fileId: string
  thumbnailFileId: string | null
  sortOrder: number
}

export async function listReceipts(organizationId: string, expenseId: string): Promise<Receipt[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('receipts')
    .select('id, expense_id, file_id, thumbnail_file_id, sort_order')
    .eq('organization_id', organizationId)
    .eq('expense_id', expenseId)
    .order('sort_order', { ascending: true })

  if (error) throw new Error(`領収書の取得に失敗しました: ${error.message}`)

  return z
    .array(receiptRowSchema)
    .parse(data ?? [])
    .map((row) => ({
      id: row.id,
      expenseId: row.expense_id,
      fileId: row.file_id,
      thumbnailFileId: row.thumbnail_file_id,
      sortOrder: row.sort_order,
    }))
}

export async function attachReceipts(
  organizationId: string,
  createdBy: string,
  expenseId: string,
  files: ReadonlyArray<{ fileId: string; thumbnailFileId: string | null }>,
): Promise<void> {
  if (files.length === 0) return

  const supabase = await createClient()

  const { error } = await supabase.from('receipts').insert(
    files.map((file, index) => ({
      organization_id: organizationId,
      expense_id: expenseId,
      file_id: file.fileId,
      thumbnail_file_id: file.thumbnailFileId,
      sort_order: index * 10,
      created_by: createdBy,
    })),
  )

  if (error) throw new Error(`領収書の紐付けに失敗しました: ${error.message}`)
}

/** 社員別の未精算額（要件 5-6）。 */
export async function getUnsettledTotal(
  organizationId: string,
  memberId: string,
): Promise<{ amount: number; count: number }> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('v_unsettled_by_member')
    .select('unsettled_amount, expense_count')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .maybeSingle()

  if (error) throw new Error(`未精算額の取得に失敗しました: ${error.message}`)
  if (data === null) return { amount: 0, count: 0 }

  const parsed = z
    .object({ unsettled_amount: z.number().nullable(), expense_count: z.number().nullable() })
    .parse(data)

  return { amount: parsed.unsettled_amount ?? 0, count: parsed.expense_count ?? 0 }
}
