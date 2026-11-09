import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { normalizeCapabilities, type Capability } from '@/modules/auth/domain/roles'

const roleRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  capabilities: z.array(z.string()),
  sort_order: z.number(),
  is_active: z.boolean(),
})

export interface CustomRole {
  id: string
  name: string
  capabilities: Capability[]
  sortOrder: number
  isActive: boolean
}

/** 会社の役職（043 を流す前の DB では空）。 */
export async function listCustomRoles(organizationId: string): Promise<CustomRole[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('organization_roles')
    .select('id, name, capabilities, sort_order, is_active')
    .eq('organization_id', organizationId)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true })

  if (error) {
    if (['42P01', 'PGRST205'].includes(error.code ?? '')) return []
    throw new Error(`役職の取得に失敗しました: ${error.message}`)
  }

  return z
    .array(roleRowSchema)
    .parse(data ?? [])
    .map((row) => ({
      id: row.id,
      name: row.name,
      capabilities: normalizeCapabilities(row.capabilities),
      sortOrder: row.sort_order,
      isActive: row.is_active,
    }))
}

export async function insertCustomRole(
  organizationId: string,
  createdBy: string,
  role: { name: string; capabilities: Capability[]; sortOrder: number },
): Promise<string> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('organization_roles')
    .insert({
      organization_id: organizationId,
      name: role.name,
      capabilities: role.capabilities,
      sort_order: role.sortOrder,
      created_by: createdBy,
      updated_by: createdBy,
    })
    .select('id')
    .single()

  if (error) {
    if (error.code === '23505') throw new DuplicateRoleNameError()
    throw new Error(`役職を作れませんでした: ${error.message}`)
  }
  return data.id
}

export async function updateCustomRole(
  organizationId: string,
  roleId: string,
  updatedBy: string,
  patch: { name?: string; capabilities?: Capability[]; sortOrder?: number; isActive?: boolean },
): Promise<void> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('organization_roles')
    .update({
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.capabilities === undefined ? {} : { capabilities: patch.capabilities }),
      ...(patch.sortOrder === undefined ? {} : { sort_order: patch.sortOrder }),
      ...(patch.isActive === undefined ? {} : { is_active: patch.isActive }),
      updated_by: updatedBy,
    })
    .eq('organization_id', organizationId)
    .eq('id', roleId)
    .select('id')

  if (error) {
    if (error.code === '23505') throw new DuplicateRoleNameError()
    throw new Error(`役職を直せませんでした: ${error.message}`)
  }
  // RLS で 0 行になったとき（鍵が無い・オーナーでない）は、直せていない
  if ((data ?? []).length === 0) throw new Error('役職を直せませんでした（権限がありません）。')
}

export class DuplicateRoleNameError extends Error {
  constructor() {
    super('同じ名前の役職があります。')
    this.name = 'DuplicateRoleNameError'
  }
}
