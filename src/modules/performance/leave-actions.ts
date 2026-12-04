'use server'

/**
 * 希望休の申請・承認・却下（050・ADR 0037。Vertex の 049・ADR 0035）。
 * 判定（会社設定・締め切り・権限・自分の分）は DB の関数が行う。ここは入力を読み、結果の文を返す。
 */

import { revalidatePath } from 'next/cache'

import { requireCapability, requireMember } from '@/modules/auth/context'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { text } from '@/modules/shared/form-data'

import { leaveReasonMessage, MAX_LEAVE_DATES_PER_REQUEST } from './domain/leave'
import { decideLeaveRequest, submitLeaveRequest } from './leave-repository'
import { syncLeaveToSheet } from './leave-sheet-sync'

const DATE = /^\d{4}-\d{2}-\d{2}$/

export async function submitLeaveRequestAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.performance_enabled || !context.settings.performance_leave_request_enabled) {
    return failure(leaveReasonMessage('leave_disabled'))
  }
  requireCapability(context, 'performance.create')

  const dates = [...new Set(formData.getAll('dates').filter((value): value is string => typeof value === 'string'))]
    .filter((value) => DATE.test(value))
    .sort()
  if (dates.length === 0) return failure(leaveReasonMessage('no_dates'))
  if (dates.length > MAX_LEAVE_DATES_PER_REQUEST) return failure(leaveReasonMessage('too_many_dates'))

  const reason = text(formData, 'reason')
  if (reason !== null && reason.length > 200) return failure('理由は 200 文字までにしてください。', { reason: '200 文字まで' })

  const result = await submitLeaveRequest({ organizationId: context.organizationId, dates, reason })
  if (!result.ok) {
    return failure(leaveReasonMessage(result.reason ?? '', { date: result.date, deadline: result.deadline }))
  }

  revalidatePath('/performance/leave')
  revalidatePath('/performance/leave/new')
  const skipped = result.skipped?.length ?? 0
  return success(
    `希望休を ${result.added ?? 0} 日申請しました。対応されるまで「未対応」として残ります。` +
      (skipped > 0 ? `（${skipped} 日はすでに申請済みのため、出し直していません）` : ''),
  )
}

export async function decideLeaveRequestAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.leave')

  const requestId = text(formData, 'request_id')
  const decision = text(formData, 'decision')
  if (requestId === null || (decision !== 'approve' && decision !== 'reject')) {
    return failure('対応する申請が指定されていません。')
  }
  const note = text(formData, 'note')
  if (decision === 'reject' && note === null) {
    return failure(leaveReasonMessage('note_required'), { note: '却下の理由を入れてください' })
  }

  const result = await decideLeaveRequest({ requestId, approve: decision === 'approve', note })
  if (!result.ok) return failure(leaveReasonMessage(result.reason ?? ''))

  // 承認した日を、シフト表のスプレッドシートにも休みとして書く（051・ADR 0038。連携している会社だけ）。
  // 書けなくても承認は済んでいる。結果は一覧に残り、「書き込み直す」「上書きする」でやり直せる
  let sheetMessage = ''
  if (decision === 'approve' && context.settings.performance_shift_sheet !== null) {
    try {
      const outcome = await syncLeaveToSheet(context, requestId, false)
      if (outcome !== null) {
        sheetMessage =
          outcome.status === 'written'
            ? ` シフト表: ${outcome.note}`
            : ` シフト表には書けませんでした: ${outcome.note}（対応済みの一覧からやり直せます）`
      }
    } catch {
      sheetMessage = ' シフト表には書けませんでした（対応済みの一覧からやり直せます）。'
    }
  }

  revalidatePath('/performance/leave')
  revalidatePath('/performance/schedule')
  return success(
    decision === 'approve'
      ? `承認しました。その日は本人の出勤予定（提出対象）から外れました。${sheetMessage}`
      : '却下しました。本人の画面に理由が出ます。',
  )
}
