import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

const partnerRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  kana: z.string().nullable(),
  category: z.string().nullable(),
  department: z.string().nullable(),
  contact_name: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  tel: z.string().nullable(),
  invoice_registration_number: z.string().nullable(),
  payment_term_id: z.string().nullable(),
  is_customer: z.boolean(),
  is_vendor: z.boolean(),
  note: z.string().nullable(),
  honorific: z.string().nullable(),
  cc_emails: z.array(z.string()),
  last_used_at: z.string().nullable(),
})

export type PartnerRow = z.infer<typeof partnerRowSchema>

export interface Partner {
  id: string
  name: string
  kana: string | null
  category: string | null
  department: string | null
  contactName: string | null
  email: string | null
  address: string | null
  tel: string | null
  invoiceRegistrationNumber: string | null
  paymentTermId: string | null
  isCustomer: boolean
  isVendor: boolean
  note: string | null
  /** 宛名の一番下に付ける敬称（御中／様）。null なら自動（担当者名は様、会社・部署は御中）。 */
  honorific: string | null
  /** 請求書の CC の初期値。 */
  ccEmails: string[]
  /** 最後に請求書を作った日時。 */
  lastUsedAt: string | null
}

function toPartner(row: PartnerRow): Partner {
  return {
    id: row.id,
    name: row.name,
    kana: row.kana,
    category: row.category,
    department: row.department,
    contactName: row.contact_name,
    email: row.email,
    address: row.address,
    tel: row.tel,
    invoiceRegistrationNumber: row.invoice_registration_number,
    paymentTermId: row.payment_term_id,
    isCustomer: row.is_customer,
    isVendor: row.is_vendor,
    note: row.note,
    honorific: row.honorific,
    ccEmails: row.cc_emails,
    lastUsedAt: row.last_used_at,
  }
}

const SELECT =
  'id, name, kana, category, department, contact_name, email, address, tel, invoice_registration_number, payment_term_id, is_customer, is_vendor, note, honorific, cc_emails, last_used_at'

export async function listPartners(organizationId: string): Promise<Partner[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('partners')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('name', { ascending: true })

  if (error) throw new Error(`取引先の取得に失敗しました: ${error.message}`)

  return z.array(partnerRowSchema).parse(data ?? []).map(toPartner)
}

export async function insertPartner(
  organizationId: string,
  createdBy: string,
  input: Omit<Partner, 'id' | 'lastUsedAt'>,
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('partners')
    .insert({
      organization_id: organizationId,
      name: input.name,
      kana: input.kana,
      category: input.category,
      department: input.department,
      contact_name: input.contactName,
      email: input.email,
      address: input.address,
      tel: input.tel,
      invoice_registration_number: input.invoiceRegistrationNumber,
      payment_term_id: input.paymentTermId,
      is_customer: input.isCustomer,
      is_vendor: input.isVendor,
      note: input.note,
      honorific: input.honorific,
      cc_emails: input.ccEmails,
      created_by: createdBy,
      updated_by: createdBy,
    })
    .select('id')
    .single()

  if (error) throw new Error(`取引先の追加に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updatePartner(
  organizationId: string,
  partnerId: string,
  updatedBy: string,
  input: Omit<Partner, 'id' | 'lastUsedAt'>,
): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase
    .from('partners')
    .update({
      name: input.name,
      kana: input.kana,
      category: input.category,
      department: input.department,
      contact_name: input.contactName,
      email: input.email,
      address: input.address,
      tel: input.tel,
      invoice_registration_number: input.invoiceRegistrationNumber,
      payment_term_id: input.paymentTermId,
      is_customer: input.isCustomer,
      is_vendor: input.isVendor,
      note: input.note,
      honorific: input.honorific,
      cc_emails: input.ccEmails,
      updated_by: updatedBy,
    })
    .eq('id', partnerId)
    .eq('organization_id', organizationId)

  if (error) throw new Error(`取引先の更新に失敗しました: ${error.message}`)
}

// ---------------------------------------------------------------------------
// 支払サイト
// ---------------------------------------------------------------------------

const paymentTermRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  label: z.string(),
  is_active: z.boolean(),
})

export interface PaymentTerm {
  id: string
  code: string
  label: string
  isActive: boolean
}

export async function listPaymentTerms(organizationId: string): Promise<PaymentTerm[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('payment_terms')
    .select('id, code, label, is_active')
    .eq('organization_id', organizationId)
    .order('sort_order', { ascending: true })

  if (error) throw new Error(`支払サイトの取得に失敗しました: ${error.message}`)

  return z
    .array(paymentTermRowSchema)
    .parse(data ?? [])
    .map((row) => ({ id: row.id, code: row.code, label: row.label, isActive: row.is_active }))
}
