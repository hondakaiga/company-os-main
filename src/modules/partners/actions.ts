'use server'

/**
 * 取引先マスタの管理（Server Action）。
 *
 * 【請求先と支払先を共用する】
 *   is_customer（請求書の宛先になる）と is_vendor（経費・受領請求書の支払先になる）を
 *   フラグで持ち、同じマスタを両方で使う（要件 2-1）。
 *
 * 【category は入力者に選ばせない仕組みの土台】
 *   ここで設定した区分から、請求書 PDF の保存フォルダが自動決定される（要件 6-7）。
 *   区分 → フォルダ名の対応は会社設定（file_categories）に持つ。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { partnersMasterEnabled } from '@/modules/organizations/settings'
import {
  failure,
  fieldErrorsFromZod,
  success,
  type ActionResult,
} from '@/modules/shared/action-result'
import { parseEmailList } from '@/modules/shared/domain/email-list'
import { checkbox, requiredText, text } from '@/modules/shared/form-data'

import { insertPartner, listPartners, updatePartner, type Partner } from './repository'

const PARTNERS_PATH = '/settings/partners'

const partnerSchema = z.object({
  name: z.string().min(1, '取引先名を入力してください。'),
  email: z
    .string()
    .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'メールアドレスの形式が正しくありません。')
    .nullable(),
  invoiceRegistrationNumber: z
    .string()
    .regex(/^T\d{13}$/, '登録番号は T に続く 13 桁の数字です（例: T1234567890123）。')
    .nullable(),
})

type PartnerInput = Omit<Partner, 'id' | 'lastUsedAt'> & { ccInvalid: string[] }

function readForm(formData: FormData): PartnerInput {
  const honorific = text(formData, 'honorific')
  const cc = parseEmailList(text(formData, 'cc_emails'))
  return {
    honorific: honorific === '御中' || honorific === '様' ? honorific : null,
    ccEmails: cc.ok ? cc.emails : [],
    ccInvalid: cc.ok ? [] : cc.invalid,
    name: requiredText(formData, 'name'),
    kana: text(formData, 'kana'),
    category: text(formData, 'category'),
    department: text(formData, 'department'),
    contactName: text(formData, 'contact_name'),
    email: text(formData, 'email'),
    address: text(formData, 'address'),
    tel: text(formData, 'tel'),
    invoiceRegistrationNumber: text(formData, 'invoice_registration_number'),
    paymentTermId: text(formData, 'payment_term_id'),
    isCustomer: checkbox(formData, 'is_customer'),
    isVendor: checkbox(formData, 'is_vendor'),
    note: text(formData, 'note'),
  }
}

function validate(input: PartnerInput): ActionResult | null {
  if (input.ccInvalid.length > 0) {
    return failure('CC のメールアドレスを確認してください。', {
      cc_emails: `形式が正しくないアドレスがあります: ${input.ccInvalid.join(', ')}`,
    })
  }

  const parsed = partnerSchema.safeParse({
    name: input.name,
    email: input.email,
    invoiceRegistrationNumber: input.invoiceRegistrationNumber,
  })

  if (!parsed.success) {
    return failure('入力内容を確認してください。', fieldErrorsFromZod(parsed.error.issues))
  }

  if (!input.isCustomer && !input.isVendor) {
    return failure('「請求先になる」「支払先になる」の少なくとも一方を選んでください。', {
      is_customer: '請求先か支払先のどちらかを選んでください。',
    })
  }

  return null
}

export async function createPartner(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!partnersMasterEnabled(context.settings)) return failure('取引先の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'master.partners')

  const input = readForm(formData)

  const invalid = validate(input)
  if (invalid) return invalid

  const existing = await listPartners(context.organizationId)
  if (existing.some((partner) => partner.name === input.name)) {
    return failure('この取引先名は既に登録されています。', {
      name: `「${input.name}」は既に登録されています。`,
    })
  }

  const partnerId = await insertPartner(context.organizationId, context.userId, input)

  await recordAudit(context, {
    action: 'partner.created',
    targetType: 'partner',
    targetId: partnerId,
    after: input,
  })

  revalidatePath(PARTNERS_PATH)
  return success(`取引先「${input.name}」を追加しました。`)
}

export async function editPartner(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!partnersMasterEnabled(context.settings)) return failure('取引先の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'master.partners')

  const partnerId = requiredText(formData, 'partner_id')
  const input = readForm(formData)

  const invalid = validate(input)
  if (invalid) return invalid

  const existing = await listPartners(context.organizationId)
  const target = existing.find((partner) => partner.id === partnerId)
  if (!target) return failure('対象の取引先が見つかりません。')

  if (existing.some((partner) => partner.id !== partnerId && partner.name === input.name)) {
    return failure('この取引先名は既に登録されています。', {
      name: `「${input.name}」は別の取引先で使われています。`,
    })
  }

  await updatePartner(context.organizationId, partnerId, context.userId, input)

  await recordAudit(context, {
    action: 'partner.updated',
    targetType: 'partner',
    targetId: partnerId,
    before: target,
    after: input,
  })

  revalidatePath(PARTNERS_PATH)
  return success(`取引先「${input.name}」を更新しました。`)
}
