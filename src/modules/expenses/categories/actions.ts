'use server'

/**
 * 勘定科目の管理（Server Action）。
 *
 * 【科目を削除しない理由】
 *   過去の経費が参照しているため、削除すると集計と履歴が壊れる。
 *   使わなくなった科目は「無効」にして、新規申請の選択肢から外すだけにする。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import {
  failure,
  fieldErrorsFromZod,
  success,
  type ActionResult,
} from '@/modules/shared/action-result'
import { integer, requiredText } from '@/modules/shared/form-data'

import { insertCategory, listCategories, updateCategory } from './repository'

const CATEGORIES_PATH = '/settings/categories'

const categorySchema = z.object({
  code: z
    .string()
    .min(1, 'コードを入力してください。')
    .regex(/^[a-z0-9_]+$/, 'コードは英小文字・数字・アンダースコアのみです（例: travel）。'),
  name: z.string().min(1, '科目名を入力してください。'),
})

export async function createCategory(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const parsed = categorySchema.safeParse({
    code: requiredText(formData, 'code'),
    name: requiredText(formData, 'name'),
  })

  if (!parsed.success) {
    return failure('入力内容を確認してください。', fieldErrorsFromZod(parsed.error.issues))
  }

  const existing = await listCategories(context.organizationId)

  if (existing.some((category) => category.code === parsed.data.code)) {
    return failure('このコードは既に使われています。', {
      code: `コード「${parsed.data.code}」は既に登録されています。`,
    })
  }

  const sortOrder = integer(formData, 'sort_order') ?? (existing.length + 1) * 10

  const categoryId = await insertCategory(context.organizationId, context.userId, {
    ...parsed.data,
    sortOrder,
  })

  await recordAudit(context, {
    action: 'expense_category.created',
    targetType: 'expense_category',
    targetId: categoryId,
    after: { ...parsed.data, sortOrder },
  })

  revalidatePath(CATEGORIES_PATH)
  return success(`勘定科目「${parsed.data.name}」を追加しました。`)
}

export async function editCategory(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const categoryId = requiredText(formData, 'category_id')
  const name = requiredText(formData, 'name')
  if (name === '') return failure('科目名を入力してください。', { name: '科目名は必須です。' })

  const existing = await listCategories(context.organizationId)
  const target = existing.find((category) => category.id === categoryId)
  if (!target) return failure('対象の勘定科目が見つかりません。')

  const sortOrder = integer(formData, 'sort_order')

  await updateCategory(context.organizationId, categoryId, context.userId, {
    name,
    ...(sortOrder !== null ? { sort_order: sortOrder } : {}),
  })

  await recordAudit(context, {
    action: 'expense_category.updated',
    targetType: 'expense_category',
    targetId: categoryId,
    before: { name: target.name, sortOrder: target.sortOrder },
    after: { name, sortOrder: sortOrder ?? target.sortOrder },
  })

  revalidatePath(CATEGORIES_PATH)
  return success(`勘定科目「${name}」を更新しました。`)
}

export async function setCategoryActive(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const categoryId = requiredText(formData, 'category_id')
  const activate = requiredText(formData, 'activate') === 'true'

  const existing = await listCategories(context.organizationId)
  const target = existing.find((category) => category.id === categoryId)
  if (!target) return failure('対象の勘定科目が見つかりません。')

  // 「わからない」科目は無効にできない。
  // 判断に迷う入力者の逃げ道が塞がると、別の科目が適当に選ばれて集計が壊れる（要件 5-3）。
  if (target.isUnknown && !activate) {
    return failure(
      '「わからない」科目は無効にできません。判断に迷う入力者の受け皿が必要なためです。',
    )
  }

  if (!activate && existing.filter((category) => category.isActive).length <= 1) {
    return failure('有効な勘定科目が 1 つも無くなるため、無効にできません。')
  }

  await updateCategory(context.organizationId, categoryId, context.userId, { is_active: activate })

  await recordAudit(context, {
    action: 'expense_category.updated',
    targetType: 'expense_category',
    targetId: categoryId,
    before: { isActive: target.isActive },
    after: { isActive: activate },
  })

  revalidatePath(CATEGORIES_PATH)

  return success(
    activate
      ? `「${target.name}」を有効にしました。`
      : `「${target.name}」を無効にしました。過去の経費の記録は残ります。`,
  )
}
