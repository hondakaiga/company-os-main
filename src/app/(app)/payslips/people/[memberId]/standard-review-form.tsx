'use client'

import { useActionState } from 'react'

import { ConfirmSubmit } from '@/components/confirm-submit'
import { addStandardHistoryAction } from '@/modules/payroll/actions'
import { IDLE } from '@/modules/shared/action-result'

/** 見直しの候補を標準報酬月額の履歴に入れる。額はサーバーでもう一度判定して決める。 */
export function AddStandardForm({
  memberId,
  reason,
  from,
  label,
  confirmation,
}: {
  memberId: string
  reason: 'regular' | 'change'
  /** 'YYYY-MM' */
  from: string
  label: string
  confirmation: string
}) {
  const [state, formAction] = useActionState(addStandardHistoryAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
      <input type="hidden" name="reason" value={reason} />
      <input type="hidden" name="from" value={from} />
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}
      <ConfirmSubmit label={label} confirmLabel="登録する" pendingLabel="登録しています…" confirmation={confirmation} />
    </form>
  )
}
