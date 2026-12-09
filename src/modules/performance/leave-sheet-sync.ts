/**
 * 承認した希望休をシフト表のスプレッドシートに書いて、結果を残す（051・ADR 0038）。
 *
 * 'use server' のファイルに置かない（置くと、画面から任意の引数で呼べる入口になってしまう）。
 * 呼ぶのは leave-actions.ts（承認したとき）と shift-sheet-actions.ts（書き込み直す・上書きする）だけ。
 * どちらも呼ぶ前に「希望休に対応する」を確かめている。結果の記録は DB でも同じことを確かめる。
 */

import 'server-only'

import { recordAudit } from '@/modules/audit/record'
import type { AuthContext } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'

import { EMPTY_PRESET } from './domain/shift-import'
import { getLeaveRequest, recordLeaveSheetResult } from './leave-repository'
import { writeLeaveToSheet, type LeaveSheetOutcome } from './shift-sheet'

/**
 * 承認した希望休 1 件を、スプレッドシートに書いて結果を残す。連携していなければ null。
 * 承認の操作（leave-actions.ts）と、一覧の「書き込み直す」「上書きする」から呼ぶ。
 */
export async function syncLeaveToSheet(
  context: AuthContext,
  requestId: string,
  force: boolean,
): Promise<LeaveSheetOutcome | null> {
  const source = context.settings.performance_shift_sheet
  if (source === null) return null

  const request = await getLeaveRequest(context.organizationId, requestId)
  if (request === null || request.status !== 'approved') return null

  const members = (await listMembers(context.organizationId))
    .filter((member) => member.isActive)
    .map((member) => ({
      id: member.id,
      displayName: member.displayName,
      displayNameKana: member.displayNameKana,
      employeeCode: member.employeeCode,
    }))

  const outcome = await writeLeaveToSheet({
    source,
    preset: context.settings.performance_shift_import_preset ?? EMPTY_PRESET,
    members,
    memberId: request.memberId,
    leaveDate: request.leaveDate,
    force,
  })

  await recordLeaveSheetResult({ requestId, status: outcome.status, note: outcome.note })
  await recordAudit(context, {
    action: 'leave_request.sheet_synced',
    targetType: 'performance_leave_request',
    targetId: requestId,
    after: { status: outcome.status, note: outcome.note, force, leave_date: request.leaveDate, member_id: request.memberId },
  })
  return outcome
}
