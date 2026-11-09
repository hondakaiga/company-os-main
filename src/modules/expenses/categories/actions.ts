'use server'

/**
 * 勘定科目の管理（Server Action）。
 *
 * 【コードは画面に出さず、自動で付ける】（2026-10-23 利用者の指示「コードは不要。科目だけあれば整理できる」）
 *   コード（expense_categories.code）は、科目名を変えても設定（交通費の入れ先 transport_category_code）との
 *   つながりが切れないようにするための、システムの中だけの背番号。利用者には見せず、追加のときに自動で付ける。
 *   その代わり、科目名は会社の中で重ならないようにする（名前だけで見分けるため）。
 *
 * 【科目を削除しない理由】
 *   過去の経費が参照しているため、削除すると集計と履歴が壊れる。
 *   使わなくなった科目は「無効」にして、新規申請の選択肢から外すだけにする。
 */

import { randomUUID } from 'node:crypto'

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
  name: z.string().trim().min(1, '科目名を入力してください。').max(40, '科目名は 40 文字までです。'),
})

/** 名前の比べ方（前後の空白と全角・半角の違いを無視する）。 */
function sameName(a: string, b: string): boolean {
  return a.normalize('NFKC').trim() === b.normalize('NFKC').trim()
}

/** システムの中だけで使う背番号（英小文字・数字・_）。利用者には見せない。 */
function newCategoryCode(): string {
  return `c_${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

export async function createCategory(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.expense')

  const parsed = categorySchema.safeParse({ name: requiredText(formData, 'name') })

  if (!parsed.success) {
    return failure('入力内容を確認してください。', fieldErrorsFromZod(parsed.error.issues))
  }

  const existing = await listCategories(context.organizationId)
  const same = existing.find((category) => sameName(category.name, parsed.data.name))
  if (same !== undefined) {
    return failure(
      same.isActive
        ? `「${same.name}」は既に登録されています。`
        : `「${same.name}」は無効にした科目として登録されています。新しく足さずに「有効にする」を押してください。`,
      { name: '同じ名前の科目があります。' },
    )
  }

  const sortOrder = integer(formData, 'sort_order') ?? (existing.length + 1) * 10
  const code = newCategoryCode()

  const categoryId = await insertCategory(context.organizationId, context.userId, {
    code,
    name: parsed.data.name,
    sortOrder,
  })

  await recordAudit(context, {
    action: 'expense_category.created',
    targetType: 'expense_category',
    targetId: categoryId,
    after: { code, name: parsed.data.name, sortOrder },
  })

  revalidatePath(CATEGORIES_PATH)
  return success(`勘定科目「${parsed.data.name}」を追加しました。`)
}

export async function editCategory(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.expense')

  const categoryId = requiredText(formData, 'category_id')
  const parsed = categorySchema.safeParse({ name: requiredText(formData, 'name') })
  if (!parsed.success) {
    return failure('入力内容を確認してください。', fieldErrorsFromZod(parsed.error.issues))
  }
  const name = parsed.data.name

  const existing = await listCategories(context.organizationId)
  const target = existing.find((category) => category.id === categoryId)
  if (!target) return failure('対象の勘定科目が見つかりません。')
  if (existing.some((category) => category.id !== categoryId && sameName(category.name, name))) {
    return failure(`「${name}」は既に登録されています。別の名前にしてください。`, {
      name: '同じ名前の科目があります。',
    })
  }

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
  requireCapability(context, 'master.expense')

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

  // 交通費の入れ先の科目を無効にすると、交通費（実績の登録画面・交通費の画面）が保存できなくなる
  if (!activate && target.code === context.settings.transport_category_code) {
    return failure(
      `「${target.name}」は交通費を入れる科目のため無効にできません。名前を変えることはできます。`,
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
