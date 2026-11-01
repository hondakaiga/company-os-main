'use client'

/**
 * 提出状況の表から、その日の扱いを 1 クリックで変える。
 *
 * 【なぜ提出設定の画面だけでは足りないか】
 *   未提出が並んでいるのを見た管理者が「この人は今日休みだ」と気づく。
 *   そのとき別の画面へ移動して人と日付を選び直させると、たいてい後回しになり、
 *   未提出が消えないまま積もって提出状況の画面が信用されなくなる。
 *   見ているその場で片付けられることが、この画面が使われ続ける条件になる。
 *
 * 【取り消しは提出設定の画面で行う】
 *   ここに「取り消す」まで置くとボタンが増えて、押し間違いが起きる。
 *   戻す操作は頻度が低いので、一覧のある提出設定の画面にまとめている。
 */

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveSubmissionExceptionAction } from '@/modules/performance/actions'
import { IDLE } from '@/modules/shared/action-result'

function Button({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? pendingLabel : label}
    </button>
  )
}

export function DayDecisionButton({
  memberId,
  workDate,
  decision,
  label,
  pendingLabel,
}: {
  memberId: string
  workDate: string
  /** 'excluded' = この日を対象から外す、'required' = この日を対象に戻す。 */
  decision: 'excluded' | 'required'
  label: string
  pendingLabel: string
}) {
  const [state, formAction] = useActionState(saveSubmissionExceptionAction, IDLE)

  if (state.status === 'success') {
    return <span className="muted">{state.message}</span>
  }

  return (
    <form data-action-status={state.status} action={formAction} className="row-actions">
      <input type="hidden" name="member_id" value={memberId} />
      <input type="hidden" name="work_date" value={workDate} />
      <input type="hidden" name="decision" value={decision} />
      <Button label={label} pendingLabel={pendingLabel} />
      {state.status === 'error' && state.message !== undefined && (
        <span className="notice error" role="alert">
          {state.message}
        </span>
      )}
    </form>
  )
}
