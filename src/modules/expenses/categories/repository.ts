import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

const categoryRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  is_unknown: z.boolean(),
  sort_order: z.number(),
  is_active: z.boolean(),
})

export interface ExpenseCategory {
  id: string
  code: string
  name: string
  isUnknown: boolean
  sortOrder: number
  isActive: boolean
}

export async function listCategories(organizationId: string): Promise<ExpenseCategory[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expense_categories')
    .select('id, code, name, is_unknown, sort_order, is_active')
    .eq('organization_id', organizationId)
    .order('sort_order', { ascending: true })

  if (error) throw new Error(`勘定科目の取得に失敗しました: ${error.message}`)

  return z
    .array(categoryRowSchema)
    .parse(data ?? [])
    .map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      isUnknown: row.is_unknown,
      sortOrder: row.sort_order,
      isActive: row.is_active,
    }))
}

export async function insertCategory(
  organizationId: string,
  createdBy: string,
  input: { code: string; name: string; sortOrder: number },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('expense_categories')
    .insert({
      organization_id: organizationId,
      code: input.code,
      name: input.name,
      sort_order: input.sortOrder,
      created_by: createdBy,
      updated_by: createdBy,
    })
    .select('id')
    .single()

  if (error) throw new Error(`勘定科目の追加に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updateCategory(
  organizationId: string,
  categoryId: string,
  updatedBy: string,
  patch: { name?: string; sort_order?: number; is_active?: boolean },
): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase
    .from('expense_categories')
    .update({ ...patch, updated_by: updatedBy })
    .eq('id', categoryId)
    .eq('organization_id', organizationId)

  if (error) throw new Error(`勘定科目の更新に失敗しました: ${error.message}`)
}
