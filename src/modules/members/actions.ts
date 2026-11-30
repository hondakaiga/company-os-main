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
import { ROLE_LABELS } from '@/modules/auth/domain/roles'
import { unlinkLineAccount } from '@/modules/line/repository'
import { parseAssignableRoleChoice } from '@/modules/roles/domain/custom-roles'
import { listCustomRoles } from '@/modules/roles/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, requiredText, text } from '@/modules/shared/form-data'

import { validateDeactivation, validateInvite, validateRoleChange } from './domain/invite'
import { sendInviteMail } from './invite-mail'
import { insertMember, listMembers, updateMember } from './repository'

const MEMBERS_PATH = '/settings/members'

export async function inviteMember(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  // 選べるのはオーナーか役職だけ（標準のメンバーは 2026-11-30 に外した。ADR 0036）
  const choice = parseAssignableRoleChoice(requiredText(formData, 'role'))
  if (!choice.ok) return failure(choice.message, { role: choice.message })
  if (choice.customRoleId !== null) {
    const customRole = (await listCustomRoles(context.organizationId)).find((item) => item.id === choice.customRoleId)
    if (customRole === undefined || !customRole.isActive) {
      return failure('その役職は使えません。画面を開き直してください。', { role: 'その役職は使えません。' })
    }
  }

  const members = await listMembers(context.organizationId)

  const validation = validateInvite(
    {
      email: requiredText(formData, 'email'),
      displayName: text(formData, 'display_name'),
      role: choice.role,
    },
    members.map((member) => member.invitedEmail),
    members.filter((member) => !member.isActive).map((member) => member.invitedEmail),
  )

  if (!validation.ok) {
    return failure(validation.message, { [validation.field]: validation.message })
  }

  const invite = { ...validation.invite, customRoleId: choice.customRoleId }
  const memberId = await insertMember(context.organizationId, context.userId, invite)

  await recordAudit(context, {
    action: 'member.added',
    targetType: 'organization_member',
    targetId: memberId,
    after: { email: invite.email, displayName: invite.displayName, role: invite.role, custom_role_id: invite.customRoleId },
  })

  revalidatePath(MEMBERS_PATH)

  const base = `${validation.invite.email} を招待しました。`
  if (!checkbox(formData, 'send_invite')) {
    return success(
      base +
        '本人にアプリのアドレスを伝えてください。このメールアドレスでログインすると利用できるようになります（ログイン画面でアドレスを入れると 6 桁のコードが届きます）。',
    )
  }

  const mail = await sendInviteMail(context, {
    email: validation.invite.email,
    displayName: validation.invite.displayName,
    memberId,
  })
  return success(
    mail.ok
      ? base + '本人に招待のメール（アプリのアドレスとログインのしかた）を送りました。'
      : base +
          (mail.reason === 'not_configured'
            ? '招待のメールは送れませんでした（メールの差出人が未設定です）。'
            : '招待のメールは送れませんでした（メールの送信に失敗しました）。') +
          '本人にアプリのアドレスを伝えてください。このメールアドレスでログインすると利用できるようになります。',
  )
}

export async function changeMemberRole(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const memberId = requiredText(formData, 'member_id')
  // オーナーか役職（custom:<役職の番号>）。標準のメンバー（役職なし）には戻せない（2026-11-30。ADR 0036）
  const choice = parseAssignableRoleChoice(requiredText(formData, 'role'))
  if (!choice.ok) return failure(choice.message)
  const { role, customRoleId } = choice

  let roleName: string = ROLE_LABELS[role]
  if (customRoleId !== null) {
    const customRole = (await listCustomRoles(context.organizationId)).find((item) => item.id === customRoleId)
    if (customRole === undefined || !customRole.isActive) {
      return failure('その役職は使えません。画面を開き直してください。')
    }
    roleName = customRole.name
  }

  const members = await listMembers(context.organizationId)
  const target = members.find((member) => member.id === memberId)

  const validation = validateRoleChange(
    members.map((member) => ({ id: member.id, role: member.role, isActive: member.isActive })),
    memberId,
    role,
  )

  if (!validation.ok) return failure(validation.message)

  // 役職の列は、鍵のある会社か、役職を外すときだけ書く（043 を流す前の DB に無い列を書かないため）
  const touchesCustomRole = customRoleId !== null || (target?.customRoleId ?? null) !== null
  await updateMember(context.organizationId, memberId, context.userId, {
    role,
    ...(touchesCustomRole ? { custom_role_id: customRoleId } : {}),
  })

  await recordAudit(context, {
    action: touchesCustomRole ? 'member.role_assigned' : 'member.role_changed',
    targetType: 'organization_member',
    targetId: memberId,
    before: { role: target?.role ?? null, custom_role_id: target?.customRoleId ?? null },
    after: { role, custom_role_id: customRoleId },
  })

  revalidatePath(MEMBERS_PATH)

  return success(`${target?.displayName ?? target?.invitedEmail ?? 'メンバー'} を「${roleName}」にしました。`)
}

/**
 * 表示名とよみがなを変える（オーナーのみ。表示名を空欄にするとメールアドレスで表示される）。
 * よみがなは、実績の社員別などをあいうえお順に並べるために使う（044。2026-11-03）。
 */
export async function changeMemberDisplayName(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const memberId = requiredText(formData, 'member_id')
  const raw = text(formData, 'display_name')
  const displayName = raw === null ? null : raw.trim()
  // よみがなの欄が無いフォーム（044 より前の画面）から来たときは、よみがなを変えない
  const hasKana = formData.has('display_name_kana')
  const kanaRaw = (text(formData, 'display_name_kana') ?? '').trim()

  if (displayName !== null && displayName.length > 50) {
    return failure('表示名は 50 文字までです。', { display_name: '50 文字までにしてください。' })
  }
  if (kanaRaw.length > 50) {
    return failure('よみがなは 50 文字までです。', { display_name_kana: '50 文字までにしてください。' })
  }

  const members = await listMembers(context.organizationId)
  const target = members.find((member) => member.id === memberId)
  if (target === undefined) return failure('対象のメンバーが見つかりません。')

  const next = displayName === '' ? null : displayName
  const nextKana = hasKana ? (kanaRaw === '' ? null : kanaRaw) : target.displayNameKana
  const nameChanged = (target.displayName ?? null) !== next
  const kanaChanged = (target.displayNameKana ?? null) !== nextKana
  if (!nameChanged && !kanaChanged) return success('表示名・よみがなは変わっていません。')

  await updateMember(context.organizationId, memberId, context.userId, {
    ...(nameChanged ? { display_name: next } : {}),
    ...(kanaChanged ? { display_name_kana: nextKana } : {}),
  })

  await recordAudit(context, {
    action: 'member.display_name_changed',
    targetType: 'organization_member',
    targetId: memberId,
    before: { display_name: target.displayName, display_name_kana: target.displayNameKana },
    after: { display_name: next, display_name_kana: nextKana },
  })

  // 表示名は多くの画面に出るため、レイアウトごと読み直させる
  revalidatePath('/', 'layout')

  if (!nameChanged) return success(`${target.displayName ?? target.invitedEmail} のよみがなを${nextKana === null ? '消しました' : `「${nextKana}」にしました`}。`)
  return success(
    next === null
      ? `${target.invitedEmail} の表示名を消しました（メールアドレスで表示されます）。`
      : `${target.invitedEmail} の表示名を「${next}」にしました。`,
  )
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

    // 停止する人の LINE 連携も外す（通知が届き続けたり、LINE でログインを試みたりしないように）。
    // 連携していない人では何も起きない。外せなくても停止は続ける（LINE ログインは停止中の人を通さない）
    try {
      await unlinkLineAccount(memberId)
    } catch (cause) {
      console.error('[members] 停止時の LINE 連携の解除に失敗しました', cause)
    }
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
      : `${target.invitedEmail} の利用を停止しました。LINE の連携も外しました。過去の経費や承認の記録は残ります。`,
  )
}
