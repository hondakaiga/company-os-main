'use server'

/**
 * メンバーの招待・ロール変更・停止（Server Action）。
 *
 * 【招待の考え方】
 *   先にメールアドレスで登録し、本人が初回 Google ログインしたときに
 *   user_id が自動で紐付く（DB トリガ）。
 *   これにより「Google アカウントを持っていれば誰でも入れる」状態を防ぐ（要件 4-1）。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { isMemberRole } from '@/modules/auth/domain/roles'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { requiredText, text } from '@/modules/shared/form-data'

import { validateDeactivation, validateInvite, validateRoleChange } from './domain/invite'
import { insertMember, listMembers, updateMember } from './repository'

const MEMBERS_PATH = '/settings/members'

export async function inviteMember(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const members = await listMembers(context.organizationId)

  const validation = validateInvite(
    {
      email: requiredText(formData, 'email'),
      displayName: text(formData, 'display_name'),
      role: requiredText(formData, 'role'),
    },
    members.map((member) => member.invitedEmail),
    members.filter((member) => !member.isActive).map((member) => member.invitedEmail),
  )

  if (!validation.ok) {
    return failure(validation.message, { [validation.field]: validation.message })
  }

  const memberId = await insertMember(context.organizationId, context.userId, validation.invite)

  await recordAudit(context, {
    action: 'member.added',
    targetType: 'organization_member',
    targetId: memberId,
    after: validation.invite,
  })

  revalidatePath(MEMBERS_PATH)

  return success(
    `${validation.invite.email} を招待しました。本人がこのメールアドレスの Google アカウントでログインすると利用できるようになります。`,
  )
}

export async function changeMemberRole(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const memberId = requiredText(formData, 'member_id')
  const role = requiredText(formData, 'role')

  if (!isMemberRole(role)) return failure('ロールを選択してください。')

  const members = await listMembers(context.organizationId)
  const target = members.find((member) => member.id === memberId)

  const validation = validateRoleChange(
    members.map((member) => ({ id: member.id, role: member.role, isActive: member.isActive })),
    memberId,
    role,
  )

  if (!validation.ok) return failure(validation.message)

  await updateMember(context.organizationId, memberId, context.userId, { role })

  await recordAudit(context, {
    action: 'member.role_changed',
    targetType: 'organization_member',
    targetId: memberId,
    before: { role: target?.role ?? null },
    after: { role },
  })

  revalidatePath(MEMBERS_PATH)

  return success(`${target?.invitedEmail ?? 'メンバー'} のロールを ${role} に変更しました。`)
}

export async function setMemberActive(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const memberId = requiredText(formData, 'member_id')
  const activate = requiredText(formData, 'activate') === 'true'

  const members = await listMembers(context.organizationId)
  const target = members.find((member) => member.id === memberId)
  if (!target) return failure('対象のメンバーが見つかりません。')

  if (!activate) {
    const validation = validateDeactivation(
      members.map((member) => ({ id: member.id, role: member.role, isActive: member.isActive })),
      memberId,
    )
    if (!validation.ok) return failure(validation.message)
  }

  await updateMember(context.organizationId, memberId, context.userId, { is_active: activate })

  await recordAudit(context, {
    action: activate ? 'member.added' : 'member.removed',
    targetType: 'organization_member',
    targetId: memberId,
    before: { is_active: target.isActive },
    after: { is_active: activate },
  })

  revalidatePath(MEMBERS_PATH)

  return success(
    activate
      ? `${target.invitedEmail} の利用を再開しました。`
      : `${target.invitedEmail} の利用を停止しました。過去の経費や承認の記録は残ります。`,
  )
}
