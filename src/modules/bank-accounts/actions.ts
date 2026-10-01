'use server'

/**
 * 振込先口座の管理（Server Action）。
 *
 * 【なぜ会社設定から独立させたか】
 *   以前は会社設定に 1 組だけ持っていたため、別の口座で請求するには
 *   会社設定を書き換える必要があり、「戻し忘れたまま次の請求書を出す」事故が起きる。
 *   口座を並べて登録し、請求書ごとに選ぶ形にすれば、書き換えは起きない。
 *
 * 【過去の請求書は変わらない】
 *   請求書には保存時点の口座の内容が凍結される（bank_snapshot）。
 *   ここで編集・削除しても、すでに発行した請求書の振込先は変わらない。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { requiredText, text } from '@/modules/shared/form-data'

import { checkBankAccount, describeBankAccount } from './domain/bank-account'
import {
  deleteBankAccount,
  insertBankAccount,
  listBankAccounts,
  setDefaultBankAccount,
  updateBankAccount,
  type BankAccountRpcResult,
} from './repository'

const BANK_ACCOUNTS_PATH = '/settings/bank-accounts'
const INVOICES_PATH = '/invoices'

function readForm(formData: FormData) {
  return checkBankAccount({
    label: text(formData, 'label') ?? '',
    bankName: text(formData, 'bank_name') ?? '',
    bankBranch: text(formData, 'bank_branch') ?? '',
    accountType: text(formData, 'account_type') ?? '',
    accountNumber: text(formData, 'account_number') ?? '',
    accountHolder: text(formData, 'account_holder') ?? '',
  })
}

function reasonMessage(result: BankAccountRpcResult): string {
  switch (result.reason) {
    case 'not_found':
      return '対象の口座が見つかりません。画面を読み込み直してください。'
    case 'not_a_member':
    case 'insufficient_role':
      return 'この操作には管理者の権限が必要です。'
    case 'last_account':
      return '最後の 1 件は削除できません。振込先が無くなると請求書を発行できなくなります。先に別の口座を登録してください。'
    default:
      return '操作できませんでした。画面を読み込み直してからもう一度お試しください。'
  }
}

export async function createBankAccount(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const checked = readForm(formData)
  if (!checked.ok) return failure('入力内容を確認してください。', checked.fieldErrors)

  const existing = await listBankAccounts(context.organizationId)

  if (existing.some((account) => account.label === checked.values.label)) {
    return failure('この名前の口座は既に登録されています。', {
      label: `「${checked.values.label}」は既に使われています。別の名前にしてください。`,
    })
  }

  // 1 件目は自動で既定にする。既定が無いと請求書の作成画面で何も選ばれていない状態になる。
  const accountId = await insertBankAccount(context.organizationId, context.userId, checked.values, {
    isDefault: existing.length === 0,
    sortOrder: existing.length,
  })

  await recordAudit(context, {
    action: 'bank_account.created',
    targetType: 'bank_account',
    targetId: accountId,
    after: checked.values,
  })

  revalidatePath(BANK_ACCOUNTS_PATH)
  revalidatePath(INVOICES_PATH)
  return success(`振込先「${checked.values.label}」を追加しました。`)
}

export async function editBankAccount(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const accountId = requiredText(formData, 'bank_account_id')

  const checked = readForm(formData)
  if (!checked.ok) return failure('入力内容を確認してください。', checked.fieldErrors)

  const existing = await listBankAccounts(context.organizationId)
  const target = existing.find((account) => account.id === accountId)
  if (target === undefined) return failure('対象の口座が見つかりません。')

  if (existing.some((account) => account.id !== accountId && account.label === checked.values.label)) {
    return failure('この名前の口座は既に登録されています。', {
      label: `「${checked.values.label}」は別の口座で使われています。`,
    })
  }

  await updateBankAccount(context.organizationId, accountId, context.userId, checked.values)

  await recordAudit(context, {
    action: 'bank_account.updated',
    targetType: 'bank_account',
    targetId: accountId,
    before: target,
    after: checked.values,
  })

  revalidatePath(BANK_ACCOUNTS_PATH)
  revalidatePath(INVOICES_PATH)
  return success(
    `振込先「${checked.values.label}」を更新しました。`
      + `（${describeBankAccount(checked.values)}）`
      + ' すでに発行した請求書の振込先は変わりません。',
  )
}

export async function removeBankAccount(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const accountId = requiredText(formData, 'bank_account_id')

  const existing = await listBankAccounts(context.organizationId)
  const target = existing.find((account) => account.id === accountId)
  if (target === undefined) return failure('対象の口座が見つかりません。')

  const result = await deleteBankAccount(accountId)
  if (!result.ok) return failure(reasonMessage(result))

  await recordAudit(context, {
    action: 'bank_account.deleted',
    targetType: 'bank_account',
    targetId: accountId,
    before: target,
  })

  revalidatePath(BANK_ACCOUNTS_PATH)
  revalidatePath(INVOICES_PATH)
  return success(
    `振込先「${target.label}」を一覧から外しました。`
      + (result['was_default'] === true ? ' 既定の振込先は別の口座に移りました。' : ''),
  )
}

export async function makeDefaultBankAccount(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const accountId = requiredText(formData, 'bank_account_id')

  const existing = await listBankAccounts(context.organizationId)
  const target = existing.find((account) => account.id === accountId)
  if (target === undefined) return failure('対象の口座が見つかりません。')

  const result = await setDefaultBankAccount(accountId)
  if (!result.ok) return failure(reasonMessage(result))

  await recordAudit(context, {
    action: 'bank_account.default_changed',
    targetType: 'bank_account',
    targetId: accountId,
    after: { label: target.label },
  })

  revalidatePath(BANK_ACCOUNTS_PATH)
  revalidatePath(INVOICES_PATH)
  return success(`「${target.label}」を既定の振込先にしました。`)
}
