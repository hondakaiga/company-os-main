'use server'

/**
 * 社内規定の登録・直す・消す（054・ADR 0044）。オーナーだけ（DB の関数も確かめる）。
 * PDF はブラウザから署名付き URL へ直接置き（storage.ts の説明）、ここで中身を確かめてから登録する。
 */

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { failure, type ActionResult } from '@/modules/shared/action-result'

import { buildPolicyPath, isOwnPolicyPath, isVisibility, validatePolicy } from './domain/policy'
import { deleteCompanyPolicy, saveCompanyPolicy } from './repository'
import { createPolicyUploadUrl, removePolicyFile, verifyUploadedPolicy } from './storage'

const REASONS: Record<string, string> = {
  insufficient_role: '社内規定を登録・変更できるのはオーナーだけです。',
  title_invalid: '名前は 1〜100 文字で入れてください。',
  description_invalid: '説明は 500 文字までです。',
  visibility_invalid: '見られる人を選んでください。',
  viewers_required: '「選んだ人だけ」のときは、1 人以上選んでください。',
  viewer_invalid: '選べるのは在籍中のメンバーだけです。',
  file_invalid: 'PDF が正しくありません。もう一度選んでください。',
  file_required: 'PDF を選んでください。',
  not_found: '見つかりません（消された可能性があります）。',
}
const reasonMessage = (reason: string | undefined) => REASONS[reason ?? ''] ?? '保存できませんでした。'

const raw = (formData: FormData, name: string) => {
  const value = formData.get(name)
  return typeof value === 'string' ? value : ''
}

/** PDF を置く場所と、1 回だけ使える署名付き URL を出す（オーナーだけ）。 */
export async function preparePolicyUpload(): Promise<{ ok: true; path: string; uploadUrl: string } | { ok: false; message: string }> {
  const context = await requireMember()
  if (context.role !== 'owner') return { ok: false, message: reasonMessage('insufficient_role') }
  const path = buildPolicyPath(context.organizationId, randomUUID())
  return { ok: true, path, uploadUrl: await createPolicyUploadUrl(path) }
}

export async function saveCompanyPolicyAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  if (context.role !== 'owner') return failure(reasonMessage('insufficient_role'))

  const policyId = raw(formData, 'policy_id') || null
  const title = raw(formData, 'title').trim()
  const description = raw(formData, 'description').trim()
  const visibility = raw(formData, 'visibility')
  const viewerIds = formData.getAll('viewer_ids').filter((value): value is string => typeof value === 'string')
  const path = raw(formData, 'file_path')
  const fileName = raw(formData, 'file_name').trim() || 'document.pdf'

  const errors = validatePolicy({
    title,
    description,
    visibility,
    viewerIds,
    hasFile: path !== '',
    isNew: policyId === null,
  })
  if (Object.keys(errors).length > 0 || !isVisibility(visibility)) return failure('入力を確かめてください。', errors)

  let file: { path: string; name: string; size: number } | null = null
  if (path !== '') {
    if (!isOwnPolicyPath(context.organizationId, path)) return failure(reasonMessage('file_invalid'))
    const checked = await verifyUploadedPolicy(path)
    if (!checked.ok) return failure(checked.message, { file: checked.message })
    file = { path, name: fileName, size: checked.size }
  }

  const result = await saveCompanyPolicy({
    organizationId: context.organizationId,
    policyId,
    title,
    description,
    visibility,
    viewerIds: visibility === 'selected' ? viewerIds : [],
    file,
  })
  if (!result.ok) {
    if (file !== null) await removePolicyFile(file.path)
    return failure(reasonMessage(result.reason))
  }

  // 差し替える前の PDF は残さない（2026-12-27 利用者の回答「古い版は残さない」）
  if (typeof result.replaced_path === 'string' && result.replaced_path !== '') {
    await removePolicyFile(result.replaced_path)
  }

  revalidatePath('/settings/policies')
  redirect(`/settings/policies?saved=${policyId === null ? 'created' : 'updated'}`)
}

export async function deleteCompanyPolicyAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  if (context.role !== 'owner') return failure(reasonMessage('insufficient_role'))
  const result = await deleteCompanyPolicy(raw(formData, 'policy_id'))
  if (!result.ok) return failure(reasonMessage(result.reason))
  revalidatePath('/settings/policies')
  redirect('/settings/policies?saved=deleted')
}
