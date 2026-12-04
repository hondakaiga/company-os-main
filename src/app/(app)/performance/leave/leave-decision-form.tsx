'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { decideLeaveRequestAction } from '@/modules/performance/leave-actions'
import { IDLE } from '@/modules/shared/action-result'

/**
 * 希望休の承認・却下（1 日ずつ）。
 * 却下は理由が要るので、「却下する」を押したときだけ理由の欄を開く（承認のほとんどは理由が要らない）。
 */
export function LeaveDecisionForm({ requestId }: { requestId: string }) {
  const [state, formAction] = useActionState(decideLeaveRequestAction, IDLE)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')

  if (state.status === 'success') {
    return (
      <p className="notice success" role="status">
        {state.message}
      </p>
    )
  }

  return (
    <form data-action-status={state.status} action={formAction} className="decision">
      <input type="hidden" name="request_id" value={requestId} />

      {state.status === 'error' && state.message !== undefined && (
        <p className="notice error" role="status">
          {state.message}
        </p>
      )}

      {rejecting ? (
        <div className="decision-return">
          <label htmlFor={`note-${requestId}`}>却下の理由</label>
          <textarea
            id={`note-${requestId}`}
            name="note"
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例: この日は人数が足りないため。本人の画面に出ます。"
            autoFocus
          />
          <div className="decision-bar">
            <span />
            <div className="decision-buttons">
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setRejecting(false)
                  setNote('')
                }}
              >
                やめる
              </button>
              <Submit decision="reject" label="却下を送る" disabled={note.trim() === ''} />
            </div>
          </div>
        </div>
      ) : (
        <div className="decision-bar">
          <span />
          <div className="decision-buttons">
            <button type="button" className="button secondary" onClick={() => setRejecting(true)}>
              却下する
            </button>
            <Submit decision="approve" label="承認する" />
          </div>
        </div>
      )}
    </form>
  )
}

function Submit({ decision, label, disabled = false }: { decision: 'approve' | 'reject'; label: string; disabled?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      name="decision"
      value={decision}
      className={decision === 'approve' ? 'button decision-approve' : 'button'}
      disabled={pending || disabled}
    >
      {pending ? '処理しています…' : label}
    </button>
  )
}
