/**
 * 給与明細 / 支払明細書の読み書き。
 *
 * 【書き込みはすべて DB 関数を経由する】
 *   payslips / payslip_items への直接の INSERT・UPDATE は画面からは行わない。
 *   合計を行から計算すること、送信済みを凍結することを
 *   1 か所（app.*）に集約する。このファイルは呼び出しと解釈だけを受け持つ。
 *
 * 【閲覧の線引き】
 *   給与は個人の収入そのものなので、本人と admin 以上だけが読める（RLS）。
 *   閲覧専用（viewer）には全員分を見せない。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import type { LedgerSlip, PaidSlip } from '@/modules/payroll/domain/ledger'

import { categoryOf, isItemCategory, type ItemCategory } from './domain/item-category'

import {
  isPayslipKind,
  isPayslipStatus,
  memberKindKey,
  readAttendance,
  type Attendance,
  type ConsumptionTaxRate,
  type PayslipItemInput,
  type PayslipKind,
  type PayslipStatus,
} from './domain/payslip'

const recipientSchema = z.object({
  name: z.string(),
  email: z.string().nullable().optional(),
  employee_code: z.string().nullable().optional(),
  // 業務委託の方だけ（036）
  registration_number: z.string().nullable().optional(),
  trade_name: z.string().nullable().optional(),
})

const payslipRowSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  kind: z.string().refine(isPayslipKind),
  year: z.number(),
  month: z.number(),
  pay_date: z.string().nullable(),
  // 034〜036 の間に送った明細だけが番号を持つ。037 から付けない（表示もしない）
  slip_number: z.string().nullable(),
  recipient_snapshot: z.unknown(),
  gross_total: z.number(),
  deduction_total: z.number(),
  net_total: z.number(),
  attendance: z.unknown(),
  taxable_total: z.number(),
  consumption_tax_rate: z.number().nullable(),
  consumption_tax: z.number(),
  status: z.string().refine(isPayslipStatus),
  note: z.string().nullable(),
  recipients: z.array(z.string()),
  pdf_file_id: z.string().nullable(),
  sent_at: z.string().nullable(),
  send_error: z.string().nullable(),
  send_attempts: z.number(),
  discarded_at: z.string().nullable(),
  discard_reason: z.string().nullable(),
  // 訂正版（038）
  corrects_payslip_id: z.string().nullable(),
  superseded_by: z.string().nullable(),
  superseded_at: z.string().nullable(),
  created_at: z.string(),
})

export interface PayslipRecipient {
  name: string
  email: string | null
  employeeCode: string | null
  /** 業務委託の方の登録番号（T＋13 桁）と屋号。作った時点の内容（036） */
  registrationNumber: string | null
  tradeName: string | null
}

export interface Payslip {
  id: string
  memberId: string
  kind: PayslipKind
  year: number
  month: number
  payDate: string | null
  /** 明細番号（034〜036 の間に送った明細だけ。037 から付けない・表示しない） */
  slipNumber: string | null
  recipient: PayslipRecipient
  grossTotal: number
  deductionTotal: number
  netTotal: number
  /** 勤怠（給与明細書だけ。036） */
  attendance: Attendance
  /** 税の対象の支給の合計（給与・賞与: 所得税の対象、業務委託: 税抜の報酬。036） */
  taxableTotal: number
  /** 業務委託の消費税率と額（036） */
  consumptionTaxRate: ConsumptionTaxRate | null
  consumptionTax: number
  status: PayslipStatus
  note: string | null
  recipients: string[]
  pdfFileId: string | null
  sentAt: string | null
  sendError: string | null
  sendAttempts: number
  discardedAt: string | null
  discardReason: string | null
  /** 訂正版のとき、元の明細（038） */
  correctsPayslipId: string | null
  /** 訂正版を作ったとき、その訂正版。入っていれば「いまの明細」ではない（038） */
  supersededBy: string | null
  /** 訂正版を本人に送った日時。入っていれば「訂正前」（038） */
  supersededAt: string | null
  createdAt: string
}

export interface PayslipItem {
  lineNo: number
  section: 'earning' | 'deduction'
  name: string
  amount: number
  /** 税の対象か（036） */
  taxable: boolean
  /** 行の種類（041）。041 より前の行は null（categoryOf で名前から推し量る） */
  category: ItemCategory | null
}

const SELECT =
  'id, member_id, kind, year, month, pay_date, slip_number, recipient_snapshot,' +
  ' gross_total, deduction_total, net_total, attendance, taxable_total, consumption_tax_rate, consumption_tax,' +
  ' status, note, recipients, pdf_file_id,' +
  ' sent_at, send_error, send_attempts, discarded_at, discard_reason,' +
  ' corrects_payslip_id, superseded_by, superseded_at, created_at'

function readCategory(section: 'earning' | 'deduction', value: string | null): ItemCategory | null {
  return value !== null && isItemCategory(section, value) ? value : null
}

function toRecipient(value: unknown): PayslipRecipient {
  const parsed = recipientSchema.safeParse(value)
  if (!parsed.success) {
    return { name: '（不明）', email: null, employeeCode: null, registrationNumber: null, tradeName: null }
  }
  return {
    name: parsed.data.name,
    email: parsed.data.email ?? null,
    employeeCode: parsed.data.employee_code ?? null,
    registrationNumber: parsed.data.registration_number ?? null,
    tradeName: parsed.data.trade_name ?? null,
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
    attendance: readAttendance(row.attendance),
    taxableTotal: row.taxable_total,
    consumptionTaxRate: row.consumption_tax_rate === 10 || row.consumption_tax_rate === 8 ? row.consumption_tax_rate : null,
    consumptionTax: row.consumption_tax,
    status: row.status,
    note: row.note,
    recipients: row.recipients,
    pdfFileId: row.pdf_file_id,
    sentAt: row.sent_at,
    sendError: row.send_error,
    sendAttempts: row.send_attempts,
    discardedAt: row.discarded_at,
    discardReason: row.discard_reason,
    correctsPayslipId: row.corrects_payslip_id,
    supersededBy: row.superseded_by,
    supersededAt: row.superseded_at,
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
    /** 支払日で絞る（'YYYY-MM-DD' の配列。振込データ。041） */
    payDates?: readonly string[]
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
    // 一度も送らずに破棄した作りかけは「削除」したものなので一覧に出さない（037）
    .or('sent_at.not.is.null,status.neq.discarded')
    .limit(filter.limit ?? 200)

  if (filter.memberId !== undefined) query = query.eq('member_id', filter.memberId)
  if (filter.year !== undefined) query = query.eq('year', filter.year)
  if (filter.month !== undefined) query = query.eq('month', filter.month)
  if (filter.statuses !== undefined) query = query.in('status', [...filter.statuses])
  if (filter.payDates !== undefined) query = query.in('pay_date', [...filter.payDates])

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
      .select('line_no, section, name, amount, taxable, category')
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
        taxable: z.boolean(),
        category: z.string().nullable(),
      }),
    )
    .parse(itemRows ?? [])
    .map((item) => ({
      lineNo: item.line_no,
      section: item.section,
      name: item.name,
      amount: item.amount,
      taxable: item.taxable,
      category: readCategory(item.section, item.category),
    }))

  return { payslip: toPayslip(payslipRowSchema.parse(row)), items }
}

/**
 * 個人・種類ごとの直近の明細（行つき）。新しい明細を前回の内容から作るために使う。
 * 破棄したものは使わない（送信済み・未送信のどちらでもよい）。
 * キーは「メンバー ID:種類」（賞与は賞与の前回、給与は給与の前回から作る）。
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
    // 訂正版を作った元の明細は使わない（訂正版の方が新しい内容。038）
    .is('superseded_by', null)
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)

  const latest = new Map<string, Payslip>()
  for (const payslip of z.array(payslipRowSchema).parse(data ?? []).map(toPayslip)) {
    const key = memberKindKey(payslip.memberId, payslip.kind)
    if (!latest.has(key)) latest.set(key, payslip)
  }
  if (latest.size === 0) return new Map()

  const { data: itemRows, error: itemError } = await supabase
    .from('payslip_items')
    .select('payslip_id, line_no, section, name, amount, taxable, category')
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
        taxable: z.boolean(),
        category: z.string().nullable(),
      }),
    )
    .parse(itemRows ?? [])
  for (const row of rows) {
    const list = itemsOf.get(row.payslip_id) ?? []
    list.push({
      lineNo: row.line_no,
      section: row.section,
      name: row.name,
      amount: row.amount,
      taxable: row.taxable,
      category: readCategory(row.section, row.category),
    })
    itemsOf.set(row.payslip_id, list)
  }

  return new Map(
    [...latest.entries()].map(([key, payslip]) => [key, { payslip, items: itemsOf.get(payslip.id) ?? [] }]),
  )
}

/**
 * 対象月より前の、個人・種類ごとの直近の明細（行なし）。月の一覧で「前回の内容で作れるか」を出すのに使う。
 * 破棄したもの・訂正版を作った元の明細は使わない（listLatestPayslipsByMember と同じ）。
 */
export async function listPreviousSummaries(
  organizationId: string,
  before: { year: number; month: number },
): Promise<Map<string, { label: string; netTotal: number; year: number; month: number; payDate: string | null }>> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('payslips')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .neq('status', 'discarded')
    .is('superseded_by', null)
    .neq('kind', 'bonus')
    .or(`year.lt.${before.year},and(year.eq.${before.year},month.lt.${before.month})`)
    // 直近 2 年分あれば足りる（1 人 1 月 1 枚）
    .gte('year', before.year - 2)
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(5000)
  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)

  const result = new Map<string, { label: string; netTotal: number; year: number; month: number; payDate: string | null }>()
  for (const payslip of z.array(payslipRowSchema).parse(data ?? []).map(toPayslip)) {
    const key = memberKindKey(payslip.memberId, payslip.kind)
    if (!result.has(key)) {
      result.set(key, {
        label: `${payslip.year}年${payslip.month}月分`,
        netTotal: payslip.netTotal,
        year: payslip.year,
        month: payslip.month,
        payDate: payslip.payDate,
      })
    }
  }
  return result
}

/** 対象月より前の、その人・種類の直近の明細（行つき）。まとめて作るときの写しの元 */
export async function findPreviousPayslip(
  organizationId: string,
  memberId: string,
  kind: PayslipKind,
  before: { year: number; month: number },
): Promise<{ payslip: Payslip; items: PayslipItem[] } | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('payslips')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('kind', kind)
    .neq('status', 'discarded')
    .is('superseded_by', null)
    .or(`year.lt.${before.year},and(year.eq.${before.year},month.lt.${before.month})`)
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)
  const id = z.array(z.object({ id: z.string() })).parse(data ?? [])[0]?.id
  return id === undefined ? null : getPayslip(organizationId, id)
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
  /** 勤怠（給与明細書だけ） */
  attendance: Attendance
  /** 消費税率（業務委託だけ。載せないなら null） */
  consumptionTaxRate: ConsumptionTaxRate | null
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
    target_items: input.items.map((item) =>
      item.section === 'earning'
        ? {
            section: item.section,
            name: item.name,
            amount: item.amount,
            taxable: item.taxable !== false,
            // 種類を選んでいない行は名前から決めて残す（041）
            category: categoryOf(input.kind, item),
          }
        : { section: item.section, name: item.name, amount: item.amount, category: categoryOf(input.kind, item) },
    ),
    target_attendance: input.attendance,
    target_tax_rate: input.consumptionTaxRate as number,
  })

  if (error) {
    // 1 人 1 月 1 枚の部分一意インデックスに当たったときは、理由として返す
    if (error.message.includes('payslips_member_month_unique')) {
      return { ok: false, reason: 'duplicate_month' }
    }
    // 訂正版の人・月・種類を変えようとしたとき（038 の guard_payslip_update）
    if (error.message.includes('a correction keeps the member')) {
      return { ok: false, reason: 'correction_locked' }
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

/** 送った給与明細書・賞与明細書を写して、訂正版（送信待ち）を作る（038）。 */
export async function startPayslipCorrection(payslipId: string): Promise<PayslipRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('start_payslip_correction', {
    target_payslip_id: payslipId,
  })

  if (error) throw new Error(`訂正版を作れませんでした: ${error.message}`)
  return parseRpc(data, '訂正版の作成')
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

// ---------------------------------------------------------------------------
// 賞与の計算に使う（036）
// ---------------------------------------------------------------------------


/** この人の賞与（破棄したもの・訂正前のもの・いま計算している明細を除く）。年度の累計と、同じ月の合計に使う */
export async function listBonusesForMember(
  organizationId: string,
  memberId: string,
  excludePayslipId: string | null,
): Promise<Array<{ payDate: string; gross: number }>> {
  const supabase = await createClient()
  let query = supabase
    .from('payslips')
    .select('id, pay_date, gross_total')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('kind', 'bonus')
    .neq('status', 'discarded')
    // 訂正前・訂正中の元の明細は数えない（訂正版と二重に数えない。038）
    .is('superseded_by', null)
    .not('pay_date', 'is', null)
  if (excludePayslipId !== null) query = query.neq('id', excludePayslipId)
  const { data, error } = await query
  if (error) throw new Error(`賞与の明細を読めませんでした: ${error.message}`)
  return (data ?? []).map((row) => ({ payDate: row.pay_date as string, gross: row.gross_total }))
}

/**
 * 前月中に払った給与（賞与を除く）の、社会保険料等を引いた額。
 * 支払日がその月にある給与明細書から、所得税の対象の支給 − 社会保険料等の行で出す。
 * 見つからなければ null（「前月の給与が無い」）。
 */
export async function findPreviousSalary(
  organizationId: string,
  memberId: string,
  payDate: string,
): Promise<{ amount: number; label: string } | null> {
  const [year, month] = payDate.split('-').map(Number) as [number, number]
  const prevYear = month === 1 ? year - 1 : year
  const prevMonth = month === 1 ? 12 : month - 1
  const from = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`
  const to = `${year}-${String(month).padStart(2, '0')}-01`

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('payslips')
    .select('id, year, month, pay_date, taxable_total')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('kind', 'salary')
    .neq('status', 'discarded')
    // 訂正前・訂正中の元の明細は数えない（訂正版と二重に数えない。038）
    .is('superseded_by', null)
    .gte('pay_date', from)
    .lt('pay_date', to)
    .order('pay_date', { ascending: false })
  if (error) throw new Error(`前月の給与明細を読めませんでした: ${error.message}`)
  if ((data ?? []).length === 0) return null

  let taxable = 0
  let social = 0
  for (const slip of data ?? []) {
    taxable += slip.taxable_total
    const { data: items, error: itemError } = await supabase
      .from('payslip_items')
      .select('name, amount, category')
      .eq('organization_id', organizationId)
      .eq('payslip_id', slip.id)
      .eq('section', 'deduction')
    if (itemError) throw new Error(`前月の給与明細の行を読めませんでした: ${itemError.message}`)
    for (const item of items ?? []) {
      const category = categoryOf('salary', { section: 'deduction', name: item.name, category: readCategory('deduction', item.category) })
      if (category === 'social') social += item.amount
    }
  }
  const first = data![0]!
  return {
    amount: Math.max(0, taxable - social),
    label: `${first.year}年${first.month}月分の給与明細（支払日 ${String(first.pay_date).replaceAll('-', '/')}）`,
  }
}

/**
 * 標準報酬月額の見直し（定時決定・随時改定）に使う、給与明細書（賞与を除く）の支給の行と勤怠。
 * 支払日が from 以降のもの。破棄した明細・訂正前の元の明細は数えない（訂正版と二重に数えない。038）。
 */
export async function listSalaryRemuneration(
  organizationId: string,
  memberId: string,
  from: string,
): Promise<
  Array<{
    payDate: string
    earnings: Array<{ name: string; amount: number; category: ItemCategory }>
    workDays?: number
    paidLeaveDays?: number
  }>
> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('payslips')
    .select('id, pay_date, attendance')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('kind', 'salary')
    .neq('status', 'discarded')
    .is('superseded_by', null)
    .gte('pay_date', from)
    .order('pay_date', { ascending: true })
  if (error) throw new Error(`給与明細を読めませんでした: ${error.message}`)
  const slips = data ?? []
  if (slips.length === 0) return []

  const { data: items, error: itemError } = await supabase
    .from('payslip_items')
    .select('payslip_id, name, amount, taxable, category')
    .eq('organization_id', organizationId)
    .eq('section', 'earning')
    .in(
      'payslip_id',
      slips.map((slip) => slip.id),
    )
  if (itemError) throw new Error(`給与明細の行を読めませんでした: ${itemError.message}`)

  return slips.map((slip) => {
    const attendance = readAttendance(slip.attendance)
    return {
      payDate: slip.pay_date as string,
      earnings: (items ?? [])
        .filter((item) => item.payslip_id === slip.id)
        .map((item) => ({
          name: item.name,
          amount: item.amount,
          category: categoryOf('salary', {
            section: 'earning',
            name: item.name,
            taxable: item.taxable,
            category: readCategory('earning', item.category),
          }),
        })),
      ...(attendance.work_days !== undefined ? { workDays: attendance.work_days } : {}),
      ...(attendance.paid_leave_days !== undefined ? { paidLeaveDays: attendance.paid_leave_days } : {}),
    }
  })
}

/**
 * 送信済みの明細（行つき）。支払日が from 以上 to 未満のもの（支払日が無い明細は対象月の 1 日で数える）。
 * 訂正版を送った元の明細は入れない（isArchivable と同じ。本人に届いた最新の内容だけ）。
 * 賃金台帳・源泉徴収簿・給与仕訳・納付一覧に使う。
 */
export async function listSentSlips(
  organizationId: string,
  filter: {
    from: string
    to: string
    memberId?: string
    kinds: readonly PayslipKind[]
    /**
     * 'sent'（既定）: 送信済みで、訂正版を送っていないもの（帳簿・納付）
     * 'current': 破棄していない、いまの内容（作りかけ・送信待ちを含む。訂正中は訂正版。年末調整）
     */
    scope?: 'sent' | 'current'
  },
): Promise<PaidSlip[]> {
  const supabase = await createClient()
  const [fromYear, fromMonth] = filter.from.split('-').map(Number) as [number, number]
  const [toYear, toMonth] = filter.to.split('-').map(Number) as [number, number]
  const fromIndex = fromYear * 12 + fromMonth - 1
  const toIndex = toYear * 12 + toMonth - 1
  let query = supabase
    .from('payslips')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .in('kind', [...filter.kinds])
    // 支払日が無い明細は、対象月で大まかに絞ってから下で正しく選ぶ
    .or(`and(pay_date.gte.${filter.from},pay_date.lt.${filter.to}),and(pay_date.is.null,year.gte.${fromYear},year.lte.${toYear})`)
    .order('pay_date', { ascending: true })
    .limit(5000)
  if (filter.memberId !== undefined) query = query.eq('member_id', filter.memberId)
  query =
    (filter.scope ?? 'sent') === 'sent'
      ? query.eq('status', 'sent').is('superseded_at', null)
      : query.neq('status', 'discarded').is('superseded_by', null)
  const { data, error } = await query
  if (error) throw new Error(`明細の取得に失敗しました: ${error.message}`)
  const slips = z
    .array(payslipRowSchema)
    .parse(data ?? [])
    .map(toPayslip)
    .filter((slip) => {
      if (slip.payDate !== null) return true
      const index = slip.year * 12 + slip.month - 1
      return index >= fromIndex && index < toIndex
    })
  if (slips.length === 0) return []

  const items: Array<{
    payslip_id: string
    line_no: number
    section: 'earning' | 'deduction'
    name: string
    amount: number
    taxable: boolean
    category: string | null
  }> = []
  // .in に渡す ID が多すぎると URL が長くなりすぎるため、200 件ずつ読む
  for (let index = 0; index < slips.length; index += 200) {
    const ids = slips.slice(index, index + 200).map((slip) => slip.id)
    const { data: rows, error: itemError } = await supabase
      .from('payslip_items')
      .select('payslip_id, line_no, section, name, amount, taxable, category')
      .eq('organization_id', organizationId)
      .in('payslip_id', ids)
    if (itemError) throw new Error(`明細の行の取得に失敗しました: ${itemError.message}`)
    items.push(
      ...z
        .array(
          z.object({
            payslip_id: z.string(),
            line_no: z.number(),
            section: z.enum(['earning', 'deduction']),
            name: z.string(),
            amount: z.number(),
            taxable: z.boolean(),
            category: z.string().nullable(),
          }),
        )
        .parse(rows ?? []),
    )
  }

  return slips.map((slip) => {
    const own = items
      .filter((item) => item.payslip_id === slip.id)
      .map((item) => ({
        section: item.section,
        name: item.name,
        amount: item.amount,
        taxable: item.taxable,
        lineNo: item.line_no,
        category: categoryOf(slip.kind, { section: item.section, name: item.name, taxable: item.taxable, category: readCategory(item.section, item.category) }),
      }))
    return toPaidSlip(slip, own)
  })
}

/**
 * 036 より前に作った明細は taxable_total を持たない（0 のまま。送信済みは書き換えられない）。
 * そのときは行から出す（行の「税の対象か」も 036 より前は全部「対象」なので、名前で通勤・立替を除く）。
 */
function toPaidSlip(slip: Payslip, own: PaidSlip['items']): PaidSlip {
  const legacy = slip.taxableTotal === 0 && slip.grossTotal > 0
  const taxableTotal = legacy
    ? own
        .filter((item) => item.section === 'earning' && item.taxable && item.category === 'pay')
        .reduce((acc, item) => acc + item.amount, 0)
    : slip.taxableTotal
  return {
    id: slip.id,
    memberId: slip.memberId,
    recipientName: slip.recipient.name,
    kind: slip.kind,
    year: slip.year,
    month: slip.month,
    payDate: slip.payDate,
    attendance: slip.attendance,
    grossTotal: slip.grossTotal,
    deductionTotal: slip.deductionTotal,
    netTotal: slip.netTotal,
    taxableTotal,
    consumptionTax: slip.consumptionTax,
    sent: slip.status === 'sent',
    corrected: slip.correctsPayslipId !== null,
    items: own,
  }
}

/**
 * 賃金台帳・源泉徴収簿に載せる明細（給与明細書・賞与明細書）。支払日がその年のもの。
 * memberId を省くと会社の全員分。
 */
export async function listLedgerSlips(organizationId: string, year: number, memberId?: string): Promise<Array<LedgerSlip & PaidSlip>> {
  const slips = await listSentSlips(organizationId, {
    from: `${year}-01-01`,
    to: `${year + 1}-01-01`,
    kinds: ['salary', 'bonus'],
    ...(memberId !== undefined ? { memberId } : {}),
  })
  return slips.filter((slip): slip is LedgerSlip & PaidSlip => slip.kind !== 'contract')
}
