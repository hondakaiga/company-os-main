/**
 * 予約送信の Cron（利用者のセッションが無い処理）専用の読み書き。
 *
 * 【なぜ秘密キーのクライアントか】
 *   Cron には利用者がいないため RLS の判定材料（auth.uid()）が無い。
 *   このファイルの関数は必ず organization_id で絞り込むこと（lib/supabase/admin.ts の義務）。
 *   状態遷移は DB 関数（claim_due_invoices / finish_invoice_send）が行い、
 *   ここから invoices を直接 UPDATE しない。
 */

import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import {
  parseOrganizationSettings,
  type OrganizationSettingRow,
} from '@/modules/organizations/settings'

import {
  INVOICE_SELECT,
  invoiceRowSchema,
  itemRowSchema,
  parseRpc,
  toInvoice,
  toItem,
  type Invoice,
  type InvoiceItem,
  type RpcResult,
} from '../repository'
import type { OrganizationProfile } from '../profile'

export async function getInvoiceForSystem(
  organizationId: string,
  invoiceId: string,
): Promise<{ invoice: Invoice; items: InvoiceItem[] } | null> {
  const supabase = createAdminClient()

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

export async function finishInvoiceSendForSystem(
  invoiceId: string,
  succeeded: boolean,
  failureMessage: string | null,
): Promise<RpcResult> {
  const supabase = createAdminClient()

  const { data, error } = await supabase.rpc('finish_invoice_send', {
    target_invoice_id: invoiceId,
    succeeded,
    failure_message: failureMessage as string,
  })

  if (error) throw new Error(`送信結果の記録に失敗しました: ${error.message}`)
  return parseRpc(data, '送信結果の記録')
}

/** 予約時刻を過ぎた請求書を「送信中」にして受け取る。 */
export async function claimDueInvoices(
  maxCount = 20,
): Promise<Array<{ invoiceId: string; organizationId: string }>> {
  const supabase = createAdminClient()

  const { data, error } = await supabase.rpc('claim_due_invoices', { max_count: maxCount })
  if (error) throw new Error(`予約送信の対象を取得できませんでした: ${error.message}`)

  return z
    .array(z.object({ invoice_id: z.string(), organization_id: z.string() }))
    .parse(data ?? [])
    .map((row) => ({ invoiceId: row.invoice_id, organizationId: row.organization_id }))
}

export async function loadOrganizationProfileForSystem(organizationId: string): Promise<OrganizationProfile> {
  const supabase = createAdminClient()

  const [{ data: org, error: orgError }, { data: rows, error: settingsError }] = await Promise.all([
    supabase.from('organizations').select('name, legal_name').eq('id', organizationId).single(),
    supabase.from('organization_settings').select('key, value').eq('organization_id', organizationId),
  ])

  if (orgError) throw new Error(`会社情報の取得に失敗しました: ${orgError.message}`)
  if (settingsError) throw new Error(`会社設定の取得に失敗しました: ${settingsError.message}`)

  const parsed = z.object({ name: z.string(), legal_name: z.string().nullable() }).parse(org)
  const { settings } = parseOrganizationSettings((rows ?? []) as OrganizationSettingRow[])

  return { name: parsed.name, legalName: parsed.legal_name, settings }
}
