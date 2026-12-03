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
  is_transport: z.boolean(),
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
  /** 交通費の画面（024）から入れた行か。直すのは交通費の画面で行う。 */
  isTransport: boolean
}

const SELECT =
  'id, payer_member_id, payer_name_other, used_on, category_id, amount, tax_rate_type,' +
  ' payment_method, description, partner_id, partner_name_raw, has_receipt, note, status,' +
  ' submitted_at, approved_at, settlement_id, created_at, created_by, is_transport'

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
    isTransport: row.is_transport,
  }
}

export interface ListExpensesFilter {
  /** 自分が立て替えた分だけに絞る。 */
  payerMemberId?: string
  status?: ExpenseStatus
  /** 使用日で絞る（両端を含む 'YYYY-MM-DD'）。一覧を月ごとに出すため */
  usedFrom?: string
  usedTo?: string
  /** 状態のいずれかに絞る（status と同時には使わない） */
  statuses?: readonly ExpenseStatus[]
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
    // 月の一覧は使用日の新しい順（同じ日は登録の新しい順）。月で絞らないときは登録の新しい順
    .order(filter.usedFrom !== undefined ? 'used_on' : 'created_at', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(filter.limit ?? 100)

  if (filter.payerMemberId !== undefined) query = query.eq('payer_member_id', filter.payerMemberId)
  if (filter.status !== undefined) query = query.eq('status', filter.status)
  if (filter.statuses !== undefined) query = query.in('status', [...filter.statuses])
  if (filter.usedFrom !== undefined) query = query.gte('used_on', filter.usedFrom)
  if (filter.usedTo !== undefined) query = query.lte('used_on', filter.usedTo)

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

/**
 * 承認待ちの経費の勘定科目だけを書き換える（承認する人が直す。2026-12-03）。
 *
 * 状態を条件に含めて 1 回の UPDATE で書く。画面を開いてから承認・差戻しされていた場合は
 * 0 行になり false を返す（読んでから書くと、その間に状態が変わりうる）。
 * 権限は RLS の expenses_update（expense.approve を持つ人）が判定する。
 */
export async function updatePendingExpenseCategory(
  organizationId: string,
  expenseId: string,
  updatedBy: string,
  categoryId: string,
): Promise<boolean> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expenses')
    .update({ category_id: categoryId, updated_by: updatedBy })
    .eq('id', expenseId)
    .eq('organization_id', organizationId)
    .eq('status', 'submitted')
    .is('deleted_at', null)
    .select('id')

  if (error) throw new Error(`勘定科目の変更に失敗しました: ${error.message}`)

  return (data ?? []).length > 0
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

// ---------------------------------------------------------------------------
// 交通費（024）
// ---------------------------------------------------------------------------

const transportRowSchema = z.object({
  id: z.string(),
  used_on: z.string(),
  amount: z.number(),
  status: z.enum(EXPENSE_STATUSES),
  transport_site_id: z.string().nullable(),
  transport_destination: z.string().nullable(),
  transport_route: z.string().nullable(),
  transport_round_trip: z.boolean().nullable(),
  note: z.string().nullable(),
})

export interface TransportExpense {
  id: string
  usedOn: string
  amount: number
  status: ExpenseStatus
  siteId: string | null
  destination: string | null
  route: string | null
  roundTrip: boolean
  /** 備考（いつもと違う日の事情） */
  note: string | null
}

/**
 * 1 か月ぶんの交通費。
 *
 * 【日付で絞って引く】
 *   交通費は 1 人 1 か月で 20 行前後になる。
 *   listExpenses の既定（新しい順 100 件）に混ぜると、
 *   数か月ぶんで他の経費が押し出される。期間を指定して別に引く。
 */
export async function listTransportExpenses(
  organizationId: string,
  memberId: string,
  range: { from: string; to: string },
): Promise<TransportExpense[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expenses')
    .select(
      'id, used_on, amount, status, transport_site_id, transport_destination, transport_route, transport_round_trip, note',
    )
    .eq('organization_id', organizationId)
    .eq('payer_member_id', memberId)
    .eq('is_transport', true)
    .is('deleted_at', null)
    .gte('used_on', range.from)
    .lte('used_on', range.to)
    .order('used_on', { ascending: true })

  if (error) throw new Error(`交通費の取得に失敗しました: ${error.message}`)

  return z.array(transportRowSchema).parse(data ?? []).map((row) => ({
    id: row.id,
    usedOn: row.used_on,
    amount: row.amount,
    status: row.status,
    siteId: row.transport_site_id,
    destination: row.transport_destination,
    route: row.transport_route,
    roundTrip: row.transport_round_trip ?? false,
    note: row.note,
  }))
}

const transportRpcSchema = z
  .object({ ok: z.boolean(), reason: z.string().optional() })
  .passthrough()

export type TransportRpcResult = z.infer<typeof transportRpcSchema>

/**
 * 1 か月ぶんの交通費をまとめて保存する。
 *
 * 1 行ずつ保存すると、画面を 1 回押すのに 20 往復する。
 * 権限と状態の最終判定は DB 関数が行う。
 */
export async function saveTransportExpenses(input: {
  memberId: string
  rows: ReadonlyArray<{
    used_on: string
    amount: number
    site_id: string | null
    destination: string | null
    route: string | null
    round_trip: boolean
    /** 備考。渡さない（undefined）ときは、入っている備考を変えない（実績の登録から保存するとき） */
    note?: string | null
  }>
  submit: boolean
}): Promise<TransportRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('save_transport_expenses', {
    target_member_id: input.memberId,
    target_rows: [...input.rows],
    target_submit: input.submit,
  })

  if (error) throw new Error(`交通費の保存に失敗しました: ${error.message}`)

  const parsed = transportRpcSchema.safeParse(data)
  if (!parsed.success) throw new Error('交通費の保存の結果を解釈できませんでした')
  return parsed.data
}

// ---------------------------------------------------------------------------
// 交通費の月間集計（実績の画面に出す）
// ---------------------------------------------------------------------------

const transportAmountRowSchema = z.object({
  payer_member_id: z.string().nullable(),
  amount: z.number(),
  status: z.string(),
})

/**
 * 期間内の交通費の行（金額と状態だけ）。
 *
 * 集計は domain/transport.ts の summarizeTransportByMember で行う。
 * RLS が効くので、全員分を見られる人には全員分、本人には自分の分だけが返る。
 */
export async function listTransportAmounts(
  organizationId: string,
  range: { from: string; to: string },
  filter: { memberId?: string } = {},
): Promise<Array<{ payerMemberId: string | null; amount: number; status: string }>> {
  const supabase = await createClient()

  let query = supabase
    .from('expenses')
    .select('payer_member_id, amount, status')
    .eq('organization_id', organizationId)
    .eq('is_transport', true)
    .is('deleted_at', null)
    .gte('used_on', range.from)
    .lte('used_on', range.to)
    .limit(5000)

  if (filter.memberId !== undefined) query = query.eq('payer_member_id', filter.memberId)

  const { data, error } = await query
  if (error) throw new Error(`交通費の取得に失敗しました: ${error.message}`)

  return z
    .array(transportAmountRowSchema)
    .parse(data ?? [])
    .map((row) => ({ payerMemberId: row.payer_member_id, amount: row.amount, status: row.status }))
}

const transportDetailRowSchema = z.object({
  payer_member_id: z.string().nullable(),
  used_on: z.string().nullable(),
  amount: z.number(),
  status: z.enum(EXPENSE_STATUSES),
  description: z.string(),
  transport_route: z.string().nullable(),
  note: z.string().nullable(),
})

/** 月次集計で社員ごとに並べる交通費の 1 行。 */
export interface TransportDetail {
  payerMemberId: string | null
  usedOn: string
  amount: number
  status: ExpenseStatus
  /** 内容（現場名）。 */
  place: string
  route: string | null
  /** 備考（いつもと違う日の事情） */
  note: string | null
}

/**
 * 期間内の交通費を 1 行ずつ（日付・現場・区間・金額・状態）。
 *
 * 月末の集計で「誰が・どの日に・どこへ・いくら」を確かめるため。
 * 下書き・差戻し・却下は会社の費用にならないので含めない（月次集計と同じ条件）。
 */
export async function listTransportDetails(
  organizationId: string,
  range: { from: string; to: string },
): Promise<TransportDetail[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expenses')
    .select('payer_member_id, used_on, amount, status, description, transport_route, note')
    .eq('organization_id', organizationId)
    .eq('is_transport', true)
    .is('deleted_at', null)
    .in('status', ['submitted', 'approved', 'awaiting_settlement', 'settled'])
    .gte('used_on', range.from)
    .lte('used_on', range.to)
    .order('used_on', { ascending: true })
    .limit(5000)

  if (error) throw new Error(`交通費の取得に失敗しました: ${error.message}`)

  return z
    .array(transportDetailRowSchema)
    .parse(data ?? [])
    .flatMap((row) =>
      row.used_on === null
        ? []
        : [
            {
              payerMemberId: row.payer_member_id,
              usedOn: row.used_on,
              amount: row.amount,
              status: row.status,
              place: row.description,
              route: row.transport_route,
              note: row.note,
            },
          ],
    )
}

// ---------------------------------------------------------------------------
// 実績の登録画面で使う交通費（その日の分と、前回の分）
// ---------------------------------------------------------------------------

const transportDayRowSchema = z.object({
  amount: z.number(),
  status: z.enum(EXPENSE_STATUSES),
  transport_route: z.string().nullable(),
  used_on: z.string().nullable(),
})

export interface TransportDay {
  amount: number
  status: ExpenseStatus
  route: string | null
  usedOn: string | null
}

/**
 * その日の交通費と、前回（その日より前で一番新しい）交通費を読む。
 *
 * - その日の分 … すでに申請済みなら画面で書き換えさせず、金額と状態を見せるため
 * - 前回の分   … 金額と区間を初期値にするため（毎日同じ金額の人が触らずに登録できる）
 */
export async function getTransportForPerformance(
  organizationId: string,
  memberId: string,
  workDate: string,
): Promise<{ today: TransportDay | null; previous: TransportDay | null }> {
  const supabase = await createClient()

  const base = () =>
    supabase
      .from('expenses')
      .select('amount, status, transport_route, used_on')
      .eq('organization_id', organizationId)
      .eq('payer_member_id', memberId)
      .eq('is_transport', true)
      .is('deleted_at', null)

  const [today, previous] = await Promise.all([
    base().eq('used_on', workDate).order('created_at', { ascending: true }).limit(1),
    base().lt('used_on', workDate).neq('status', 'rejected').order('used_on', { ascending: false }).limit(1),
  ])
  if (today.error) throw new Error(`交通費の取得に失敗しました: ${today.error.message}`)
  if (previous.error) throw new Error(`交通費の取得に失敗しました: ${previous.error.message}`)

  const toDay = (rows: unknown): TransportDay | null => {
    const row = z.array(transportDayRowSchema).parse(rows ?? [])[0]
    return row === undefined
      ? null
      : { amount: row.amount, status: row.status, route: row.transport_route, usedOn: row.used_on }
  }

  return { today: toDay(today.data), previous: toDay(previous.data) }
}
