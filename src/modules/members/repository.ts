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
  // 役職（043）。043 を流す前の DB では無い
  custom_role_id: z.string().nullable().optional(),
  // よみがな（044）。044 を流す前の DB では無い
  display_name_kana: z.string().nullable().optional(),
  is_active: z.boolean(),
  deleted_at: z.string().nullable(),
  created_at: z.string(),
})

export interface Member {
  id: string
  userId: string | null
  invitedEmail: string
  displayName: string | null
  /** よみがな（あいうえお順に並べるため。044） */
  displayNameKana: string | null
  role: MemberRole
  /** 役職（鍵のある会社だけで使う。ADR 0030） */
  customRoleId: string | null
  employeeCode: string | null
  isActive: boolean
  createdAt: string
  /** user_id が付いていれば、本人が一度ログインしている。 */
  hasSignedIn: boolean
}

export async function listMembers(organizationId: string): Promise<Member[]> {
  const supabase = await createClient()

  const columns = 'id, user_id, invited_email, display_name, role, employee_code, is_active, deleted_at, created_at'
  const read = (select: string) =>
    supabase
      .from('organization_members')
      .select(select)
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      .order('created_at', { ascending: true })

  let { data, error } = await read(`${columns}, custom_role_id, display_name_kana`)
  // 043・044 を流す前の DB（役職・よみがなの列が無い）でも一覧は出す
  if (error?.code === '42703') ({ data, error } = await read(`${columns}, custom_role_id`))
  if (error?.code === '42703') ({ data, error } = await read(columns))

  if (error) throw new Error(`メンバーの取得に失敗しました: ${error.message}`)

  return z
    .array(memberRowSchema)
    .parse(data ?? [])
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      invitedEmail: row.invited_email,
      displayName: row.display_name,
      displayNameKana: row.display_name_kana ?? null,
      role: row.role,
      customRoleId: row.custom_role_id ?? null,
      employeeCode: row.employee_code,
      isActive: row.is_active,
      createdAt: row.created_at,
      hasSignedIn: row.user_id !== null,
    }))
}

export async function insertMember(
  organizationId: string,
  createdBy: string,
  invite: { email: string; displayName: string | null; role: MemberRole; customRoleId?: string | null },
): Promise<string> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('organization_members')
    .insert({
      organization_id: organizationId,
      invited_email: invite.email,
      display_name: invite.displayName,
      role: invite.role,
      // 役職を付けて招待する（2026-11-30。ADR 0036）。役職が無いときは列を書かない
      ...(invite.customRoleId ? { custom_role_id: invite.customRoleId } : {}),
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
  patch: {
    role?: MemberRole
    custom_role_id?: string | null
    display_name_kana?: string | null
    is_active?: boolean
    display_name?: string | null
    employee_code?: string | null
  },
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
