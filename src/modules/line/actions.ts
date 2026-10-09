'use server'

/**
 * LINE 連携の Server Action。
 *
 *   コードを出す → issueLinkCodeAction  （本人。自分の分だけ）
 *   解除する     → unlinkLineAction     （本人、または admin 以上が他人の分を）
 *
 * 【権限の最終判定は DB 関数が行う】
 *   ここで先に確かめるのは、分かりやすいメッセージを返すためだけ。
 */

import { revalidatePath } from 'next/cache'

import { requireCapability, requireMember } from '@/modules/auth/context'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { requiredText } from '@/modules/shared/form-data'

import { sendLineTest } from './notify'
import { issueLinkCode, unlinkLineAccount } from './repository'

const LINE_PATH = '/settings/line'

function describeReason(reason: string | undefined): string {
  switch (reason) {
    case 'not_a_member':
      return 'この会社のメンバーとして登録されていません。管理者にご確認ください。'
    case 'not_own_record':
      return '他の方の連携を解除する権限がありません。'
    case 'not_linked':
      return 'まだ連携されていません。'
    case 'code_generation_failed':
      return 'コードを作れませんでした。もう一度お試しください。'
    default:
      return '処理できませんでした。画面を再読み込みしてからもう一度お試しください。'
  }
}

export async function issueLinkCodeAction(
  _previous: ActionResult,
  _formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  const result = await issueLinkCode(context.organizationId)

  if (!result.ok) return failure(describeReason(result.reason))

  revalidatePath(LINE_PATH)
  return success(
    `連携コード ${result.code ?? ''} を発行しました。${result.expires_in_minutes ?? 10} 分以内に、公式アカウントのトークへこの数字を送ってください。`,
  )
}

export async function unlinkLineAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  await requireMember()

  const memberId = requiredText(formData, 'member_id')
  if (memberId === null) return failure('対象が指定されていません。')

  const result = await unlinkLineAccount(memberId)
  if (!result.ok) return failure(describeReason(result.reason))

  revalidatePath(LINE_PATH)
  return success('連携を解除しました。通知は届かなくなります。')
}

/**
 * 自分の LINE へテストを 1 通送る（管理者）。
 *
 * 本番のデータを作らずに「通知が届くか」だけを確かめるための入口。
 * 無料枠は 1 通ぶん消費する。
 */
export async function sendLineTestAction(
  _previous: ActionResult,
  _formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  const result = await sendLineTest(context.organizationId, context.memberId)

  revalidatePath(LINE_PATH)
  return result.ok ? success(result.message) : failure(result.message)
}
