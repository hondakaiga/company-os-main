/**
 * 請求書の読み書き。
 *
 * 【書き込みはすべて DB 関数を経由する】
 *   invoices / invoice_items への INSERT・UPDATE は authenticated に与えていない（015）。
 *   作成・修正・送信開始・破棄は app.* の関数が権限と状態を確認してから行う。
 *   このファイルは、その呼び出しと結果の解釈だけを受け持つ。
 *
 * 利用者のいない処理（予約送信の Cron）からの読み書きは send/system-repository.ts にある。
 * このファイルは常に利用者のセッション（RLS）で動く。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import { paymentTermRuleSchema } from '@/modules/organizations/settings'

import type { BankAccountSnapshot } from '@/modules/bank-accounts/domain/bank-account'

import { isInvoiceStatus, type InvoiceStatus } from './domain/invoice'
import type { PaymentTermRule } from './domain/due-date'
import type { Receivable } from './domain/receivable'

// ---------------------------------------------------------------------------
// 型
// ---------------------------------------------------------------------------

const billToSchema = z.object({
  name: z.string(),
  department: z.string().nullable().optional(),
  contact_name: z.string().nullable().optional(),
  honorific: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  postal_code: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
})

/**
 * 請求書に凍結された振込先（016）。
 *
 * 口座マスタ（bank_accounts）を後から編集・削除しても、
 * 発行済みの請求書の振込先は変わってはならないため、請求書側に焼き付けてある。
 */
const bankSnapshotSchema = z.object({
  label: z.string().nullable().optional(),
  bank_name: z.string().nullable().optional(),
  bank_branch: z.string().nullable().optional(),
  account_type: z.string().nullable().optional(),
  account_number: z.string().nullable().optional(),
  account_holder: z.string().nullable().optional(),
})

export const invoiceRowSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  // 番号は承認者が送信・予約するときに付ける（034）。作りかけは null
  invoice_number: z.string().nullable(),
  partner_id: z.string(),
  bill_to_snapshot: z.unknown(),
  bank_account_id: z.string().nullable(),
  bank_snapshot: z.unknown(),
  recipients: z.array(z.string()),
  cc: z.array(z.string()),
  requested_send_mode: z.string(),
  requested_send_at: z.string().nullable(),
  issue_date: z.string(),
  due_date: z.string(),
  subject: z.string(),
  note: z.string().nullable(),
  status: z.string().refine(isInvoiceStatus),
  subtotal_10: z.number(),
  tax_10: z.number(),
  subtotal_8: z.number(),
  tax_8: z.number(),
  subtotal_exempt: z.number(),
  total: z.number(),
  tax_round: z.string(),
  scheduled_at: z.string().nullable(),
  approved_by: z.string().nullable(),
  approved_at: z.string().nullable(),
  sent_at: z.string().nullable(),
  pdf_file_id: z.string().nullable(),
  corrects_invoice_id: z.string().nullable(),
  discarded_at: z.string().nullable(),
  discard_reason: z.string().nullable(),
  send_error: z.string().nullable(),
  send_attempts: z.number(),
  last_send_attempt_at: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
})

export const INVOICE_SELECT =
  'id, organization_id, invoice_number, partner_id, bill_to_snapshot, bank_account_id, bank_snapshot, recipients, cc, requested_send_mode, requested_send_at, issue_date, due_date, subject, note, status, ' +
  'subtotal_10, tax_10, subtotal_8, tax_8, subtotal_exempt, total, tax_round, scheduled_at, approved_by, approved_at, ' +
  'sent_at, pdf_file_id, corrects_invoice_id, discarded_at, discard_reason, send_error, send_attempts, last_send_attempt_at, created_by, created_at'

export const itemRowSchema = z.object({
  line_no: z.number(),
  name: z.string(),
  quantity: z.union([z.number(), z.string()]).transform(Number),
  unit_price: z.number(),
  tax_rate: z.number(),
  line_amount: z.number(),
})

export interface BillTo {
  name: string
  department: string | null
  contactName: string | null
  /** 取引先に設定した敬称（御中／様）。null なら自動。 */
  honorific: string | null
  email: string | null
  postalCode: string | null
  address: string | null
}

export interface InvoiceItem {
  lineNo: number
  name: string
  quantity: number
  unitPrice: number
  taxRate: number
  lineAmount: number
}

export interface Invoice {
  id: string
  organizationId: string
  /** 請求書番号。承認者が送信・予約するときに付く（034）。作りかけは null */
  invoiceNumber: string | null
  partnerId: string
  billTo: BillTo
  /** 選んだ振込先口座。口座を削除した後も、どれを選んだかの手がかりとして残る。 */
  bankAccountId: string | null
  /** 発行時点の振込先。未設定の組織・移行前の請求書では null。 */
  bank: BankAccountSnapshot | null
  recipients: string[]
  cc: string[]
  /** 作成者が希望した送信タイミング。承認者の画面の初期値になる（実際の予約は承認時）。 */
  requestedSendMode: 'now' | 'schedule'
  requestedSendAt: string | null
  issueDate: string
  dueDate: string
  subject: string
  note: string | null
  status: InvoiceStatus
  subtotal10: number
  tax10: number
  subtotal8: number
  tax8: number
  subtotalExempt: number
  total: number
  taxRound: string
  scheduledAt: string | null
  approvedBy: string | null
  approvedAt: string | null
  sentAt: string | null
  pdfFileId: string | null
  correctsInvoiceId: string | null
  discardedAt: string | null
  discardReason: string | null
  sendError: string | null
  sendAttempts: number
  lastSendAttemptAt: string | null
  createdBy: string | null
  createdAt: string
}

export function toInvoice(row: z.infer<typeof invoiceRowSchema>): Invoice {
  const billTo = billToSchema.safeParse(row.bill_to_snapshot)
  const snapshot = billTo.success ? billTo.data : { name: '（宛名を読めません）' }

  const bank = bankSnapshotSchema.safeParse(row.bank_snapshot)

  return {
    id: row.id,
    organizationId: row.organization_id,
    invoiceNumber: row.invoice_number,
    partnerId: row.partner_id,
    billTo: {
      name: snapshot.name,
      department: snapshot.department ?? null,
      contactName: snapshot.contact_name ?? null,
      honorific: snapshot.honorific ?? null,
      email: snapshot.email ?? null,
      postalCode: snapshot.postal_code ?? null,
      address: snapshot.address ?? null,
    },
    bankAccountId: row.bank_account_id,
    bank: bank.success
      ? {
          label: bank.data.label ?? '',
          bankName: bank.data.bank_name ?? '',
          bankBranch: bank.data.bank_branch ?? '',
          accountType: bank.data.account_type ?? '',
          accountNumber: bank.data.account_number ?? '',
          accountHolder: bank.data.account_holder ?? '',
        }
      : null,
    recipients: row.recipients,
    cc: row.cc,
    requestedSendMode: row.requested_send_mode === 'schedule' ? 'schedule' : 'now',
    requestedSendAt: row.requested_send_at,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    subject: row.subject,
    note: row.note,
    status: row.status as InvoiceStatus,
    subtotal10: row.subtotal_10,
    tax10: row.tax_10,
    subtotal8: row.subtotal_8,
    tax8: row.tax_8,
    subtotalExempt: row.subtotal_exempt,
    total: row.total,
    taxRound: row.tax_round,
    scheduledAt: row.scheduled_at,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    sentAt: row.sent_at,
    pdfFileId: row.pdf_file_id,
    correctsInvoiceId: row.corrects_invoice_id,
    discardedAt: row.discarded_at,
    discardReason: row.discard_reason,
    sendError: row.send_error,
    sendAttempts: row.send_attempts,
    lastSendAttemptAt: row.last_send_attempt_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  }
}

export function toItem(row: z.infer<typeof itemRowSchema>): InvoiceItem {
  return {
    lineNo: row.line_no,
    name: row.name,
    quantity: row.quantity,
    unitPrice: row.unit_price,
    taxRate: row.tax_rate,
    lineAmount: row.line_amount,
  }
}

// ---------------------------------------------------------------------------
// 読み出し
// ---------------------------------------------------------------------------

export async function listInvoices(
  organizationId: string,
  filter: {
    statuses?: InvoiceStatus[]
    /** 請求日で絞る（両端を含む 'YYYY-MM-DD'）。済んだ請求書を月ごとに出すため */
    issueFrom?: string
    issueTo?: string
    limit?: number
  } = {},
): Promise<Invoice[]> {
  const supabase = await createClient()

  let query = supabase
    .from('invoices')
    .select(INVOICE_SELECT)
    .eq('organization_id', organizationId)
    .order('issue_date', { ascending: false })
    .order('invoice_number', { ascending: false, nullsFirst: true })
    .order('created_at', { ascending: false })
    // 番号の無いまま破棄した作りかけは「削除」したものなので一覧に出さない（034）
    .or('invoice_number.not.is.null,status.neq.discarded')
    .limit(filter.limit ?? 200)

  if (filter.statuses !== undefined && filter.statuses.length > 0) {
    query = query.in('status', filter.statuses)
  }
  if (filter.issueFrom !== undefined) query = query.gte('issue_date', filter.issueFrom)
  if (filter.issueTo !== undefined) query = query.lte('issue_date', filter.issueTo)

  const { data, error } = await query
  if (error) throw new Error(`請求書の取得に失敗しました: ${error.message}`)

  return z.array(invoiceRowSchema).parse(data ?? []).map(toInvoice)
}

export async function getInvoice(
  organizationId: string,
  invoiceId: string,
): Promise<{ invoice: Invoice; items: InvoiceItem[] } | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('invoices')
    .select(INVOICE_SELECT)
    .eq('organization_id', organizationId)
    .eq('id', invoiceId)
    .maybeSingle()

  if (error) throw new Error(`請求書の取得に失敗しました: ${error.message}`)
  if (data === null) return null

  const { data: items, error: itemsError } = await supabase
    .from('invoice_items')
    .select('line_no, name, quantity, unit_price, tax_rate, line_amount')
    .eq('organization_id', organizationId)
    .eq('invoice_id', invoiceId)
    .order('line_no', { ascending: true })

  if (itemsError) throw new Error(`明細の取得に失敗しました: ${itemsError.message}`)

  return {
    invoice: toInvoice(invoiceRowSchema.parse(data)),
    items: z.array(itemRowSchema).parse(items ?? []).map(toItem),
  }
}

/**
 * 取引先ごとの直近の請求書（明細つき）。新しい請求書を前回の内容から作るために使う。
 * 破棄したものは使わない（送信済み・送信待ちのどちらでもよい）。
 */
export async function listLatestInvoicesByPartner(
  organizationId: string,
): Promise<Map<string, { invoice: Invoice; items: InvoiceItem[] }>> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('invoices')
    .select(INVOICE_SELECT)
    .eq('organization_id', organizationId)
    .neq('status', 'discarded')
    .order('issue_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(`請求書の取得に失敗しました: ${error.message}`)

  const latest = new Map<string, Invoice>()
  for (const invoice of z.array(invoiceRowSchema).parse(data ?? []).map(toInvoice)) {
    if (!latest.has(invoice.partnerId)) latest.set(invoice.partnerId, invoice)
  }
  if (latest.size === 0) return new Map()

  const ids = [...latest.values()].map((invoice) => invoice.id)
  const { data: itemRows, error: itemsError } = await supabase
    .from('invoice_items')
    .select('invoice_id, line_no, name, quantity, unit_price, tax_rate, line_amount')
    .eq('organization_id', organizationId)
    .in('invoice_id', ids)
    .order('line_no', { ascending: true })
  if (itemsError) throw new Error(`明細の取得に失敗しました: ${itemsError.message}`)

  const itemsOf = new Map<string, InvoiceItem[]>()
  for (const row of itemRows ?? []) {
    const list = itemsOf.get(row.invoice_id) ?? []
    list.push(toItem(itemRowSchema.parse(row)))
    itemsOf.set(row.invoice_id, list)
  }

  return new Map(
    [...latest.entries()].map(([partnerId, invoice]) => [partnerId, { invoice, items: itemsOf.get(invoice.id) ?? [] }]),
  )
}

export interface PaymentTermWithRule {
  id: string
  label: string
  rule: PaymentTermRule | null
}

/** 支払サイトとその計算ルール。支払期日の自動計算に使う。 */
export async function listPaymentTermRules(organizationId: string): Promise<PaymentTermWithRule[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('payment_terms')
    .select('id, label, rule, is_active')
    .eq('organization_id', organizationId)
    .order('sort_order', { ascending: true })

  if (error) throw new Error(`支払サイトの取得に失敗しました: ${error.message}`)

  return z
    .array(z.object({ id: z.string(), label: z.string(), rule: z.unknown(), is_active: z.boolean() }))
    .parse(data ?? [])
    .filter((row) => row.is_active)
    .map((row) => {
      const rule = paymentTermRuleSchema.safeParse(row.rule)
      return { id: row.id, label: row.label, rule: rule.success ? rule.data : null }
    })
}

export interface InvoiceEmail {
  id: string
  to: string[]
  subject: string
  status: string
  error: string | null
  sentAt: string | null
  createdAt: string
}

/** 請求書の送信記録（要件 7-4）。閲覧は admin 以上（RLS）。 */
export async function listInvoiceEmails(organizationId: string, invoiceId: string): Promise<InvoiceEmail[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('email_messages')
    .select('id, to_addresses, subject, status, error, sent_at, created_at')
    .eq('organization_id', organizationId)
    .eq('related_type', 'invoice')
    .eq('related_id', invoiceId)
    .order('created_at', { ascending: false })

  if (error) throw new Error(`送信記録の取得に失敗しました: ${error.message}`)

  return z
    .array(
      z.object({
        id: z.string(),
        to_addresses: z.array(z.string()),
        subject: z.string(),
        status: z.string(),
        error: z.string().nullable(),
        sent_at: z.string().nullable(),
        created_at: z.string(),
      }),
    )
    .parse(data ?? [])
    .map((row) => ({
      id: row.id,
      to: row.to_addresses,
      subject: row.subject,
      status: row.status,
      error: row.error,
      sentAt: row.sent_at,
      createdAt: row.created_at,
    }))
}

// ---------------------------------------------------------------------------
// DB 関数の呼び出し
// ---------------------------------------------------------------------------

const rpcResultSchema = z
  .object({
    ok: z.boolean(),
    reason: z.string().optional(),
    line_no: z.number().optional(),
    address: z.string().optional(),
    current_status: z.string().optional(),
    /** 入金を断ったときの残額（022）。画面に「残りいくらか」を出すために使う。 */
    remaining: z.number().optional(),
  })
  .passthrough()

export type RpcResult = z.infer<typeof rpcResultSchema>

export function parseRpc(data: unknown, label: string): RpcResult {
  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error(`${label}の結果を解釈できませんでした`)
  return parsed.data
}

export interface SaveInvoiceInput {
  invoiceId: string | null
  partnerId: string
  issueDate: string
  dueDate: string
  subject: string
  note: string | null
  items: ReadonlyArray<{ name: string; quantity: number; unitPrice: number; taxRate: number }>
  sendMode: 'now' | 'schedule'
  sendAt: string | null
  /** 振込先。null なら既定の口座が使われる（DB 側で解決する）。 */
  bankAccountId: string | null
}

export async function saveInvoice(input: SaveInvoiceInput): Promise<RpcResult> {
  const supabase = await createClient()

  // 金額は渡さない。DB が明細から計算する（ADR 0007 決定 1）
  const { data, error } = await supabase.rpc('save_invoice', {
    target_invoice_id: input.invoiceId as string,
    target_partner_id: input.partnerId,
    target_issue_date: input.issueDate,
    target_due_date: input.dueDate,
    target_subject: input.subject,
    target_note: input.note as string,
    target_items: input.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      tax_rate: item.taxRate,
    })),
    target_send_mode: input.sendMode,
    target_send_at: input.sendAt as string,
    target_bank_account_id: input.bankAccountId as string,
  })

  if (error) throw new Error(`請求書の保存に失敗しました: ${error.message}`)
  return parseRpc(data, '請求書の保存')
}

export async function beginInvoiceSend(input: {
  invoiceId: string
  mode: 'now' | 'schedule'
  scheduledAt: string | null
  recipients: string[]
  cc: string[]
  pdfFileId: string
}): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('begin_invoice_send', {
    target_invoice_id: input.invoiceId,
    send_mode: input.mode,
    target_scheduled_at: input.scheduledAt as string,
    target_recipients: input.recipients,
    target_pdf_file_id: input.pdfFileId,
    target_cc: input.cc,
  })

  if (error) throw new Error(`送信の開始に失敗しました: ${error.message}`)
  return parseRpc(data, '送信の開始')
}

/**
 * 請求書に番号を付ける（034）。承認者が送信・予約する PDF を作る直前に呼ぶ。
 * すでに付いていればその番号が返る（何度呼んでも番号は 1 つしか使わない）。
 */
export async function assignInvoiceNumber(invoiceId: string): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('assign_invoice_number', { target_invoice_id: invoiceId })

  if (error) throw new Error(`請求書番号を付けられませんでした: ${error.message}`)
  return parseRpc(data, '請求書番号の付与')
}

export async function finishInvoiceSend(
  invoiceId: string,
  succeeded: boolean,
  failureMessage: string | null,
): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('finish_invoice_send', {
    target_invoice_id: invoiceId,
    succeeded,
    failure_message: failureMessage as string,
  })

  if (error) throw new Error(`送信結果の記録に失敗しました: ${error.message}`)
  return parseRpc(data, '送信結果の記録')
}

export async function discardInvoice(invoiceId: string, reason: string | null): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('discard_invoice', {
    target_invoice_id: invoiceId,
    reason: reason as string,
  })

  if (error) throw new Error(`請求書の破棄に失敗しました: ${error.message}`)
  return parseRpc(data, '請求書の破棄')
}

/** 「送信中」のまま止まった請求書を、送信記録に基づいて送信済み／未送信に戻す（015 の 13）。 */
export async function recoverStuckInvoice(invoiceId: string): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('recover_stuck_invoice', { target_invoice_id: invoiceId })

  if (error) throw new Error(`送信状況の確認に失敗しました: ${error.message}`)
  return parseRpc(data, '送信状況の確認')
}

export interface RegisterPartnerInput {
  organizationId: string
  name: string
  department: string | null
  contactName: string | null
  honorific: string | null
  category: string | null
  email: string | null
  cc: string[]
  paymentTermId: string | null
}

/** 請求書の作成画面から請求先を新規登録する（GAS 版フォームの「＋ 新規取引先」）。同名があればそれを返す。 */
export async function registerPartnerForInvoice(input: RegisterPartnerInput): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('register_partner_for_invoice', {
    target_organization_id: input.organizationId,
    partner_name: input.name,
    partner_department: input.department as string,
    partner_contact_name: input.contactName as string,
    partner_honorific: input.honorific as string,
    partner_category: input.category as string,
    partner_email: input.email as string,
    partner_cc: input.cc,
    partner_payment_term_id: input.paymentTermId as string,
  })

  if (error) throw new Error(`取引先の登録に失敗しました: ${error.message}`)
  return parseRpc(data, '取引先の登録')
}

// ---------------------------------------------------------------------------
// 入金と未入金（022）
// ---------------------------------------------------------------------------

const receivableRowSchema = z.object({
  invoice_id: z.string(),
  invoice_number: z.string(),
  partner_id: z.string(),
  partner_name: z.string(),
  subject: z.string(),
  issue_date: z.string(),
  due_date: z.string(),
  total: z.number(),
  paid_total: z.number(),
  outstanding: z.number(),
  last_paid_on: z.string().nullable(),
  payment_count: z.number(),
})

/**
 * 送信済み請求書ごとの未入金額。
 *
 * 【ビューから読む】
 *   入金は 1 件の請求書に何回も入りうる。明細を全部読んでアプリで足すと、
 *   請求書が増えるほど運ぶ行が増える。足し算は DB（v_invoice_receivables）に任せる。
 *
 * @param onlyOpen true なら残額があるものだけ。未入金の画面はこちらを使う。
 */
export async function listReceivables(
  organizationId: string,
  options: { onlyOpen?: boolean; limit?: number } = {},
): Promise<Receivable[]> {
  const supabase = await createClient()

  let query = supabase
    .from('v_invoice_receivables')
    .select(
      'invoice_id, invoice_number, partner_id, partner_name, subject, issue_date, due_date, total, paid_total, outstanding, last_paid_on, payment_count',
    )
    .eq('organization_id', organizationId)
    .order('due_date', { ascending: true })
    .limit(options.limit ?? 500)

  if (options.onlyOpen === true) query = query.gt('outstanding', 0)

  const { data, error } = await query
  if (error) throw new Error(`未入金の取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = receivableRowSchema.parse(row)
    return {
      invoiceId: parsed.invoice_id,
      invoiceNumber: parsed.invoice_number,
      partnerId: parsed.partner_id,
      partnerName: parsed.partner_name,
      subject: parsed.subject,
      issueDate: parsed.issue_date,
      dueDate: parsed.due_date,
      total: parsed.total,
      paidTotal: parsed.paid_total,
      outstanding: parsed.outstanding,
      lastPaidOn: parsed.last_paid_on,
      paymentCount: parsed.payment_count,
    }
  })
}

/** 1 件の請求書の入金状況（詳細画面の「入金」欄）。送信前の請求書なら null。 */
export async function getReceivable(
  organizationId: string,
  invoiceId: string,
): Promise<Receivable | null> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('v_invoice_receivables')
    .select(
      'invoice_id, invoice_number, partner_id, partner_name, subject, issue_date, due_date, total, paid_total, outstanding, last_paid_on, payment_count',
    )
    .eq('organization_id', organizationId)
    .eq('invoice_id', invoiceId)
    .maybeSingle()

  if (error) throw new Error(`入金状況の取得に失敗しました: ${error.message}`)
  if (data === null) return null

  const parsed = receivableRowSchema.parse(data)
  return {
    invoiceId: parsed.invoice_id,
    invoiceNumber: parsed.invoice_number,
    partnerId: parsed.partner_id,
    partnerName: parsed.partner_name,
    subject: parsed.subject,
    issueDate: parsed.issue_date,
    dueDate: parsed.due_date,
    total: parsed.total,
    paidTotal: parsed.paid_total,
    outstanding: parsed.outstanding,
    lastPaidOn: parsed.last_paid_on,
    paymentCount: parsed.payment_count,
  }
}

const paymentRowSchema = z.object({
  id: z.string(),
  paid_on: z.string(),
  amount: z.number(),
  method: z.string().nullable(),
  note: z.string().nullable(),
  voided_at: z.string().nullable(),
  void_reason: z.string().nullable(),
  created_at: z.string(),
})

export interface InvoicePayment {
  id: string
  paidOn: string
  amount: number
  method: string | null
  note: string | null
  voidedAt: string | null
  voidReason: string | null
  createdAt: string
}

/** 1 件の請求書に記録された入金。取り消した分も返す（履歴として画面に出す）。 */
export async function listInvoicePayments(
  organizationId: string,
  invoiceId: string,
): Promise<InvoicePayment[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('invoice_payments')
    .select('id, paid_on, amount, method, note, voided_at, void_reason, created_at')
    .eq('organization_id', organizationId)
    .eq('invoice_id', invoiceId)
    .order('paid_on', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) throw new Error(`入金履歴の取得に失敗しました: ${error.message}`)

  return (data ?? []).map((row) => {
    const parsed = paymentRowSchema.parse(row)
    return {
      id: parsed.id,
      paidOn: parsed.paid_on,
      amount: parsed.amount,
      method: parsed.method,
      note: parsed.note,
      voidedAt: parsed.voided_at,
      voidReason: parsed.void_reason,
      createdAt: parsed.created_at,
    }
  })
}

/** 入金を 1 件記録する（admin 以上。残額を超える額と未来日付は DB 側で断る）。 */
export async function recordInvoicePayment(input: {
  invoiceId: string
  paidOn: string
  amount: number
  method: string | null
  note: string | null
}): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('record_invoice_payment', {
    target_invoice: input.invoiceId,
    target_paid_on: input.paidOn,
    target_amount: input.amount,
    target_method: input.method as string,
    target_note: input.note as string,
  })

  if (error) throw new Error(`入金の記録に失敗しました: ${error.message}`)
  return parseRpc(data, '入金の記録')
}

/** 入金の記録を取り消す（admin 以上。行は消さない）。 */
export async function voidInvoicePayment(paymentId: string, reason: string): Promise<RpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('void_invoice_payment', {
    target_payment: paymentId,
    target_reason: reason,
  })

  if (error) throw new Error(`入金の取り消しに失敗しました: ${error.message}`)
  return parseRpc(data, '入金の取り消し')
}
