'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { writeLeaveToSheetAction } from '@/modules/performance/shift-sheet-actions'
import { IDLE } from '@/modules/shared/action-result'

/**
 * 承認した希望休を、シフト表のスプレッドシートに書き込み直す（051・ADR 0038）。
 *   書けなかった（failed）・まだ書いていない → 「書き込む」
 *   出勤の記号が入っていた（conflict）       → 「上書きする」（その日の出勤の記号を希望休の記号に書き換える）
 */
export function LeaveSheetForm({ requestId, conflict }: { requestId: string; conflict: boolean }) {
  const [state, formAction] = useActionState(writeLeaveToSheetAction, IDLE)

  return (
    <form action={formAction} className="decision" data-action-status={state.status}>
      <input type="hidden" name="request_id" value={requestId} />
      {conflict && <input type="hidden" name="force" value="1" />}
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}
      <div className="decision-bar">
        <span className="hint">{conflict ? 'シフト表のその日は出勤になっています。' : ''}</span>
        <div className="decision-buttons">
          <Submit label={conflict ? 'シフト表を上書きする' : 'シフト表に書き込む'} />
        </div>
      </div>
    </form>
  )
}

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '書き込んでいます…' : label}
    </button>
  )
}
