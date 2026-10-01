import 'server-only'

/**
 * 振込先口座の読み書き。
 *
 * 【削除と既定の切り替えは DB 関数を使う】
 *   - 削除は論理削除で、最後の 1 つは消させない。
 *   - 既定は組織に 1 つだけ（部分一意インデックス）。
 *   どちらも「読んでから書く」実装にすると、同時に操作されたときに
 *   振込先が 0 件になったり既定が 2 つになったりする。
 *   判定と更新を 1 つのトランザクションに閉じるため、app.* の関数に任せる。
 */

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import type { BankAccountValues } from './domain/bank-account'

const rowSchema = z.object({
  id: z.string(),
  label: z.string(),
  bank_name: z.string(),
  bank_branch: z.string(),
  account_type: z.string(),
  account_number: z.string(),
  account_holder: z.string(),
  is_default: z.boolean(),
  sort_order: z.number(),
})

export interface BankAccount {
  id: string
  label: string
  bankName: string
  bankBranch: string
  accountType: string
  accountNumber: string
  accountHolder: string
  /** 請求書の作成画面で最初から選ばれている口座。組織に 1 つだけ。 */
  isDefault: boolean
  sortOrder: number
}

const SELECT = 'id, label, bank_name, bank_branch, account_type, account_number, account_holder, is_default, sort_order'

function toBankAccount(row: z.infer<typeof rowSchema>): BankAccount {
  return {
    id: row.id,
    label: row.label,
    bankName: row.bank_name,
    bankBranch: row.bank_branch,
    accountType: row.account_type,
    accountNumber: row.account_number,
    accountHolder: row.account_holder,
    isDefault: row.is_default,
    sortOrder: row.sort_order,
  }
}

/** 使える口座（論理削除していないもの）を、既定を先頭にして返す。 */
export async function listBankAccounts(organizationId: string): Promise<BankAccount[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('bank_accounts')
    .select(SELECT)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('is_default', { ascending: false })
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) throw new Error(`振込先口座の取得に失敗しました: ${error.message}`)

  return z.array(rowSchema).parse(data ?? []).map(toBankAccount)
}

export async function insertBankAccount(
  organizationId: string,
  createdBy: string,
  values: BankAccountValues,
  options: { isDefault: boolean; sortOrder: number },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('bank_accounts')
    .insert({
      organization_id: organizationId,
      label: values.label,
      bank_name: values.bankName,
      bank_branch: values.bankBranch,
      account_type: values.accountType,
      account_number: values.accountNumber,
      account_holder: values.accountHolder,
      is_default: options.isDefault,
      sort_order: options.sortOrder,
      created_by: createdBy,
      updated_by: createdBy,
    })
    .select('id')
    .single()

  if (error) throw new Error(`振込先口座の追加に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updateBankAccount(
  organizationId: string,
  accountId: string,
  updatedBy: string,
  values: BankAccountValues,
): Promise<void> {
  const supabase = await createClient()

  // is_default はここでは触らない（既定の切り替えは set_default_bank_account に任せる）
  const { error } = await supabase
    .from('bank_accounts')
    .update({
      label: values.label,
      bank_name: values.bankName,
      bank_branch: values.bankBranch,
      account_type: values.accountType,
      account_number: values.accountNumber,
      account_holder: values.accountHolder,
      updated_by: updatedBy,
    })
    .eq('id', accountId)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)

  if (error) throw new Error(`振込先口座の更新に失敗しました: ${error.message}`)
}

const rpcResultSchema = z.object({ ok: z.boolean(), reason: z.string().optional() }).passthrough()

export type BankAccountRpcResult = z.infer<typeof rpcResultSchema>

export async function deleteBankAccount(accountId: string): Promise<BankAccountRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('delete_bank_account', { target_id: accountId })
  if (error) throw new Error(`振込先口座の削除に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('振込先口座の削除の結果を解釈できませんでした')
  return parsed.data
}

export async function setDefaultBankAccount(accountId: string): Promise<BankAccountRpcResult> {
  const supabase = await createClient()

  const { data, error } = await supabase.rpc('set_default_bank_account', { target_id: accountId })
  if (error) throw new Error(`既定の振込先の変更に失敗しました: ${error.message}`)

  const parsed = rpcResultSchema.safeParse(data)
  if (!parsed.success) throw new Error('既定の振込先の変更の結果を解釈できませんでした')
  return parsed.data
}
