'use server'

/**
 * 会社ごとの役職を作る・直す（ADR 0030）。
 *
 * 使えるのは、有料オプションの鍵（custom_roles）がある会社のオーナーだけ。
 * DB でも同じ条件で止めている（organization_roles の RLS）。ここでの確認は、分かる言葉で断るため。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember, type AuthContext } from '@/modules/auth/context'
import { CAPABILITIES } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, requiredText, text } from '@/modules/shared/form-data'

import { canDeactivateRole, validateRoleInput } from './domain/custom-roles'
import {
  DuplicateRoleNameError,
  insertCustomRole,
  listCustomRoles,
  updateCustomRole,
} from './repository'

const ROLES_PATH = '/settings/roles'

function requireLicensed(context: AuthContext): ActionResult | null {
  if (!context.licensedFeatures.has('custom_roles')) {
    return failure('この会社では役職を使えません（有料オプションの契約が要ります）。')
  }
  return null
}

function pickedCapabilities(formData: FormData): string[] {
  return CAPABILITIES.filter((capability) => checkbox(formData, `cap_${capability}`))
}

function sortOrderOf(formData: FormData, fallback: number): number {
  const raw = text(formData, 'sort_order')
  const value = raw === null ? Number.NaN : Number(raw)
  return Number.isInteger(value) && value >= 0 && value <= 999 ? value : fallback
}

export async function createRoleAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')
  const denied = requireLicensed(context)
  if (denied) return denied

  const input = validateRoleInput(text(formData, 'name') ?? '', pickedCapabilities(formData))
  if (!input.ok) return failure(input.message)

  const existing = await listCustomRoles(context.organizationId)
  const sortOrder = sortOrderOf(formData, (existing.at(-1)?.sortOrder ?? 0) + 1)

  let roleId: string
  try {
    roleId = await insertCustomRole(context.organizationId, context.userId, {
      name: input.name,
      capabilities: input.capabilities,
      sortOrder,
    })
  } catch (error) {
    if (error instanceof DuplicateRoleNameError) return failure('同じ名前の役職があります。別の名前にしてください。')
    throw error
  }

  await recordAudit(context, {
    action: 'role.created',
    targetType: 'organization_role',
    targetId: roleId,
    after: { name: input.name, capabilities: input.capabilities, sort_order: sortOrder },
  })

  revalidatePath(ROLES_PATH)
  return success(`役職「${input.name}」を作りました。メンバーの画面で、この役職を付けられます。`)
}

export async function updateRoleAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')
  const denied = requireLicensed(context)
  if (denied) return denied

  const roleId = requiredText(formData, 'role_id')
  const roles = await listCustomRoles(context.organizationId)
  const before = roles.find((role) => role.id === roleId)
  if (before === undefined) return failure('役職が見つかりません。画面を開き直してください。')

  const input = validateRoleInput(text(formData, 'name') ?? '', pickedCapabilities(formData))
  if (!input.ok) return failure(input.message)

  const isActive = checkbox(formData, 'is_active')
  if (before.isActive && !isActive) {
    const members = await listMembers(context.organizationId)
    const using = members.filter((member) => member.isActive && member.customRoleId === roleId).length
    if (!canDeactivateRole(using)) {
      return failure(
        `この役職の人が ${using} 名います。先にメンバーの画面で別のロール・役職に変えてから、使わないようにしてください。`,
      )
    }
  }

  const sortOrder = sortOrderOf(formData, before.sortOrder)
  try {
    await updateCustomRole(context.organizationId, roleId, context.userId, {
      name: input.name,
      capabilities: input.capabilities,
      sortOrder,
      isActive,
    })
  } catch (error) {
    if (error instanceof DuplicateRoleNameError) return failure('同じ名前の役職があります。別の名前にしてください。')
    throw error
  }

  await recordAudit(context, {
    action: 'role.updated',
    targetType: 'organization_role',
    targetId: roleId,
    before: { name: before.name, capabilities: before.capabilities, sort_order: before.sortOrder, is_active: before.isActive },
    after: { name: input.name, capabilities: input.capabilities, sort_order: sortOrder, is_active: isActive },
  })

  revalidatePath(ROLES_PATH)
  revalidatePath('/settings/members')
  return success(`役職「${input.name}」を保存しました。この役職の人の次の操作から反映されます。`)
}
