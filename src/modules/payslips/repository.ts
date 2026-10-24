/**
 * 給与明細 / 支払明細書の読み書き。
 *
 * 【書き込みはすべて DB 関数を経由する】
 *   payslips / payslip_items への直接の INSERT・UPDATE は画面からは行わない。
 *   合計を行から計算すること、番号を払い出すこと、送信済みを凍結することを
 *   1 か所（app.*）に集約する。このファイルは呼び出しと解釈だけを受け持つ。
 *
 * 【閲覧の線引き】
 *   給与は個人の収入そのものなので、本人と admin 以上だけが読める（RLS）。
 *   閲覧専用（viewer）には全員分を見せない。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import {
  isPayslipKind,
  isPayslipStatus,
  type PayslipItemInput,
  type PayslipKind,
  type PayslipStatus,
} from './domain/payslip'

const recipientSchema = z.object({
  name: z.string(),
  email: z.string().nullable().optional(),
  employee_code: z.string().nullable().optional(),
})

const payslipRowSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  kind: z.string().refine(isPayslipKind),
  year: z.number(),
  month: z.number(),
  pay_date: z.string().nullable(),
  // 番号は送るときに付ける（034）。作りかけは null
  slip_number: z.string().nullable(),
  recipient_snapshot: z.unknown(),
  gross_total: z.number(),
  deduction_total: z.number(),
  net_total: z.number(),
  status: z.string().refine(isPayslipStatus),
  note: z.string().nullable(),
  recipients: z.array(z.string()),
  pdf_file_id: z.string().nullable(),
  sent_at: z.string().nullable(),
  send_error: z.string().nullable(),
  send_attempts: z.number(),
  discarded_at: z.string().nullable(),
  discard_reason: z.string().nullable(),
  created_at: z.string(),
})

export interface PayslipRecipient {
  name: string
  email: string | null
  employeeCode: string | null
}

export interface Payslip {
  id: string
  memberId: string
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  /** 明細番号。送るときに付く（034）。作りかけは null */
  slipNumber: string | null
  recipient: PayslipRecipient
  grossTotal: number
  deductionTotal: number
  netTotal: number
  status: PayslipStatus
  note: string | null
  recipients: string[]
  pdfFileId: string | null
  sentAt: string | null
  sendError: string | null
  sendAttempts: number
  discardedAt: string | null
  discardReason: string | null
  createdAt: string
}

export interface PayslipItem {
  lineNo: number
  section: 'earning' | 'deduction'
  name: string
  amount: number
}

const SELECT =
  'id, member_id, kind, year, month, pay_date, slip_number, recipient_snapshot,' +
  ' gross_total, deduction_total, net_total, status, note, recipients, pdf_file_id,' +
  ' sent_at, send_error, send_attempts, discarded_at, discard_reason, created_at'

function toRecipient(value: unknown): PayslipRecipient {
  const parsed = recipientSchema.safeParse(value)
  if (!parsed.success) return { name: '（不明）', email: null, employeeCode: null }
  return {
    name: parsed.data.name,
    email: parsed.data.email ?? null,
    employeeCode: parsed.data.employee_code ?? null,
  }
}

function toPayslip(row: z.infer<typeof payslipRowSchema>): Payslip {
  return {
    id: row.id,
    memberId: row.member_id,
    kind: row.kind,
    year: row.year,
    month: row.month,
    payDate: row.pay_date,
    slipNumber: row.slip_number,
    recipient: toRecipient(row.recipient_snapshot),
    grossTotal: row.gross_total,
    deductionTotal: row.deduction_total,
    netTotal: row.net_total,
    status: row.status,
    note: row.note,
    recipients: row.recipients,
    pdfFileId: row.pdf_file_id,
    sentAt: row.sent_at,
    sendError: row.send_error,
    sendAttempts: row.send_attempts,
    discardedAt: row.discarded_at,
    discardReason: row.discard_reason,
    createdAt: row.created_at,
  }
}

/**
 * 明細の一覧。新しい月から順に返す。
 *
 * RLS が効くので、member は自分の分だけが返る。絞り込みは画面の都合で足す。
 */
export async function listPayslips(
  organizationId: string,
  filter: {
    memberId?: string
    year?: number
    /** 対象月で絞る（year と一緒に使う） */
    month?: number
    statuses?: readonly PayslipStatus[]
    limit?: number
  } = {},
): Promise<Payslip[]> {
  const supabase = await createClient()

  let query = supabase
    .from('payslips')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .order('created_at', { ascending: false })
    // 番号の無いまま破棄した作りかけは「削除」したものなので一覧に出さない（034）
    .or('slip_number.not.is.null,status.neq.discarded')
    .limit(filter.limit ?? 200)

  if (filter.memberId !== undefined) query = query.eq('member_id', filter.memberId)
  if (filter.year !== undefined) query = query.eq('year', filter.year)
  if (filter.month !== undefined) query = query.eq('month', filter.month)
  if (filter.statuses !== undefined) query = query.in('status', [...filter.statuses])

  const { data, error } = await query
  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)

  return z.array(payslipRowSchema).parse(data ?? []).map(toPayslip)
}

export async function getPayslip(
  organizationId: string,
  payslipId: string,
): Promise<{ payslip: Payslip; items: PayslipItem[] } | null> {
  const supabase = await createClient()

  const [{ data: row, error }, { data: itemRows, error: itemError }] = await Promise.all([
    supabase
      .from('payslips')
      .select(SELECT)
      .eq('organization_id', organizationId)
      .eq('id', payslipId)
      .maybeSingle(),
    supabase
      .from('payslip_items')
      .select('line_no, section, name, amount')
      .eq('organization_id', organizationId)
      .eq('payslip_id', payslipId)
      .order('section', { ascending: true })
      .order('line_no', { ascending: true }),
  ])

  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)
  if (itemError) throw new Error(`明細の行の取得に失敗しました: ${itemError.message}`)
  if (row === null) return null

  const items = z
    .array(
      z.object({
        line_no: z.number(),
        section: z.enum(['earning', 'deduction']),
        name: z.string(),
        amount: z.number(),
      }),
    )
    .parse(itemRows ?? [])
    .map((item) => ({
      lineNo: item.line_no,
      section: item.section,
      name: item.name,
      amount: item.amount,
    }))

  return { payslip: toPayslip(payslipRowSchema.parse(row)), items }
}

/**
 * 人ごとの直近の明細（行つき）。新しい明細を前回の内容から作るために使う。
 * 破棄したものは使わない（送信済み・未送信のどちらでもよい）。
 */
export async function listLatestPayslipsByMember(
  organizationId: string,
): Promise<Map<string, { payslip: Payslip; items: PayslipItem[] }>> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('payslips')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .neq('status', 'discarded')
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)

  const latest = new Map<string, Payslip>()
  for (const payslip of z.array(payslipRowSchema).parse(data ?? []).map(toPayslip)) {
    if (!latest.has(payslip.memberId)) latest.set(payslip.memberId, payslip)
  }
  if (latest.size === 0) return new Map()

  const { data: itemRows, error: itemError } = await supabase
    .from('payslip_items')
    .select('payslip_id, line_no, section, name, amount')
    .eq('organization_id', organizationId)
    .in('payslip_id', [...latest.values()].map((payslip) => payslip.id))
    .order('section', { ascending: true })
    .order('line_no', { ascending: true })
  if (itemError) throw new Error(`明細の行の取得に失敗しました: ${itemError.message}`)

  const itemsOf = new Map<string, PayslipItem[]>()
  const rows = z
    .array(
      z.object({
        payslip_id: z.string(),
        line_no: z.number(),
        section: z.enum(['earning', 'deduction']),
        name: z.string(),
        amount: z.number(),
      }),
    )
    .parse(itemRows ?? [])
  for (const row of rows) {
    const list = itemsOf.get(row.payslip_id) ?? []
    list.push({ lineNo: row.line_no, section: row.section, name: row.name, amount: row.amount })
    itemsOf.set(row.payslip_id, list)
  }

  return new Map(
    [...latest.entries()].map(([memberId, payslip]) => [memberId, { payslip, items: itemsOf.get(payslip.id) ?? [] }]),
  )
}

// ---------------------------------------------------------------------------
// 書き込み（DB 関数経由）
// ---------------------------------------------------------------------------

const rpcSchema = z
  .object({
    ok: z.boolean(),
    reason: z.string().optional(),
    line_no: z.number().optional(),
    address: z.string().optional(),
    current_status: z.string().optional(),
  })
  .passthrough()

export type PayslipRpcResult = z.infer<typeof rpcSchema>

function parseRpc(data: unknown, label: string): PayslipRpcResult {
  const parsed = rpcSchema.safeParse(data)
  if (!parsed.success) throw new Error(`${label}の結果を解釈できませんでした`)
  return parsed.data
}

export interface SavePayslipInput {
  payslipId: string | null
  memberId: string
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  note: string | null
  items: readonly PayslipItemInput[]
}

/** 保存する。合計は渡さない（DB が行から計算する）。 */
export async function savePayslip(input: SavePayslipInput): Promise<PayslipRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('save_payslip', {
    target_payslip_id: input.payslipId as string,
    target_member_id: input.memberId,
    target_kind: input.kind,
    target_year: input.year,
    target_month: input.month,
    target_pay_date: input.payDate as string,
    target_note: input.note as string,
    target_items: input.items.map((item) => ({
      section: item.section,
      name: item.name,
      amount: item.amount,
    })),
  })

  if (error) {
    // 1 人 1 月 1 枚の部分一意インデックスに当たったときは、理由として返す
    if (error.message.includes('payslips_member_month_unique')) {
      return { ok: false, reason: 'duplicate_month' }
    }
    throw new Error(`明細の保存に失敗しました: ${error.message}`)
  }
  return parseRpc(data, '明細の保存')
}

export async function beginPayslipSend(input: {
  payslipId: string
  recipients: readonly string[]
  pdfFileId: string
}): Promise<PayslipRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('begin_payslip_send', {
    target_payslip_id: input.payslipId,
    target_recipients: [...input.recipients],
    target_pdf_file_id: input.pdfFileId,
  })

  if (error) throw new Error(`送信の開始に失敗しました: ${error.message}`)
  return parseRpc(data, '送信の開始')
}

/**
 * 明細に番号を付ける（034）。送る PDF を作る直前に呼ぶ。
 * すでに付いていればその番号が返る（何度呼んでも番号は 1 つしか使わない）。
 */
export async function assignPayslipNumber(payslipId: string): Promise<PayslipRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('assign_payslip_number', { target_payslip_id: payslipId })

  if (error) throw new Error(`明細番号を付けられませんでした: ${error.message}`)
  return parseRpc(data, '明細番号の付与')
}

export async function finishPayslipSend(
  payslipId: string,
  succeeded: boolean,
  failureMessage: string | null,
): Promise<PayslipRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('finish_payslip_send', {
    target_payslip_id: payslipId,
    succeeded,
    failure_message: failureMessage as string,
  })

  if (error) throw new Error(`送信結果の記録に失敗しました: ${error.message}`)
  return parseRpc(data, '送信結果の記録')
}

export async function discardPayslip(
  payslipId: string,
  reason: string | null,
): Promise<PayslipRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('discard_payslip', {
    target_payslip_id: payslipId,
    reason: reason as string,
  })

  if (error) throw new Error(`明細の破棄に失敗しました: ${error.message}`)
  return parseRpc(data, '明細の破棄')
}
