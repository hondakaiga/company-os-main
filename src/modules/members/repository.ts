import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'
import { isMemberRole, type MemberRole } from '@/modules/auth/domain/roles'

const memberRowSchema = z.object({
  id: z.string(),
  user_id: z.string().nullable(),
  invited_email: z.string(),
  display_name: z.string().nullable(),
  role: z.string().refine(isMemberRole, 'unknown role'),
  employee_code: z.string().nullable(),
  is_active: z.boolean(),
  deleted_at: z.string().nullable(),
  created_at: z.string(),
})

export interface Member {
  id: string
  userId: string | null
  invitedEmail: string
  displayName: string | null
  role: MemberRole
  employeeCode: string | null
  isActive: boolean
  createdAt: string
  /** user_id が付いていれば、本人が一度ログインしている。 */
  hasSignedIn: boolean
}

export async function listMembers(organizationId: string): Promise<Member[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('organization_members')
    .select('id, user_id, invited_email, display_name, role, employee_code, is_active, deleted_at, created_at')
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })

  if (error) throw new Error(`メンバーの取得に失敗しました: ${error.message}`)

  return z
    .array(memberRowSchema)
    .parse(data ?? [])
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      invitedEmail: row.invited_email,
      displayName: row.display_name,
      role: row.role,
      employeeCode: row.employee_code,
      isActive: row.is_active,
      createdAt: row.created_at,
      hasSignedIn: row.user_id !== null,
    }))
}

export async function insertMember(
  organizationId: string,
  createdBy: string,
  invite: { email: string; displayName: string | null; role: MemberRole },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('organization_members')
    .insert({
      organization_id: organizationId,
      invited_email: invite.email,
      display_name: invite.displayName,
      role: invite.role,
      created_by: createdBy,
      updated_by: createdBy,
    })
    .select('id')
    .single()

  if (error) throw new Error(`メンバーの追加に失敗しました: ${error.message}`)

  return z.object({ id: z.string() }).parse(data).id
}

export async function updateMember(
  organizationId: string,
  memberId: string,
  updatedBy: string,
  patch: { role?: MemberRole; is_active?: boolean; display_name?: string | null; employee_code?: string | null },
): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase
    .from('organization_members')
    .update({ ...patch, updated_by: updatedBy })
    .eq('id', memberId)
    // RLS でも組織は絞られるが、アプリ側でも明示する
    .eq('organization_id', organizationId)

  if (error) throw new Error(`メンバーの更新に失敗しました: ${error.message}`)
}
