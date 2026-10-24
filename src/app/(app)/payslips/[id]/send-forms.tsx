'use client'

/**
 * 明細の送信と破棄。
 *
 * 【送信は 1 回押すだけにしない】
 *   給与の誤送信は影響が大きい。送信先を画面に大きく出し、
 *   押す前に相手と金額が見えている状態にする。
 */

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { discardPayslipAction, sendPayslipAction } from '@/modules/payslips/actions'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

function Messages({ state }: { state: ActionResult }) {
  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p
          className={state.status === 'error' ? 'notice error' : 'notice success'}
          role="status"
          style={{ whiteSpace: 'pre-wrap' }}
        >
          {state.message}
        </p>
      )}
      {state.fieldErrors !== undefined && Object.keys(state.fieldErrors).length > 0 && (
        <ul className="notice error">
          {Object.entries(state.fieldErrors).map(([field, message]) => (
            <li key={field}>{message}</li>
          ))}
        </ul>
      )}
    </>
  )
}

function Submit({ label, secondary = false }: { label: string; secondary?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className={secondary ? 'button secondary' : 'button'} disabled={pending}>
      {pending ? '処理しています…' : label}
    </button>
  )
}

export function SendPayslipForm({
  payslipId,
  recipientName,
  defaultRecipients,
  isRetry,
}: {
  payslipId: string
  recipientName: string
  defaultRecipients: readonly string[]
  isRetry: boolean
}) {
  const [state, formAction] = useActionState(sendPayslipAction, IDLE)

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="payslip_id" value={payslipId} />
      <Messages state={state} />

      <div className="field">
        <label htmlFor="recipients">送信先（1 行に 1 つ）</label>
        <textarea
          id="recipients"
          name="recipients"
          rows={2}
          defaultValue={defaultRecipients.join('\n')}
          required
        />
        <p className="hint">
          この明細は <strong>{recipientName}</strong> さん宛です。宛先を確かめてください。
        </p>
      </div>

      <div className="recipient-box">{defaultRecipients.join(' / ')}</div>

      <Submit label={isRetry ? '再送する' : '本人に送る'} />
    </form>
  )
}

export function DiscardPayslipForm({
  payslipId,
  slipNumber,
}: {
  payslipId: string
  /** 作りかけは null（送るときに番号が付く。034） */
  slipNumber: string | null
}) {
  const [state, formAction] = useActionState(discardPayslipAction, IDLE)
  const [open, setOpen] = useState(false)
  // 番号の無い作りかけは、番号を使っていないので「削除」（一覧からも消える）
  const unnumbered = slipNumber === null

  if (!open) {
    return (
      <button type="button" className="button danger" onClick={() => setOpen(true)}>
        {unnumbered ? '削除する' : '破棄する'}
      </button>
    )
  }

  return (
    <form action={formAction} className="confirm-panel stack">
      <input type="hidden" name="payslip_id" value={payslipId} />
      <Messages state={state} />

      {unnumbered ? (
        <p className="muted">この作りかけの明細を削除します。まだ番号を付けていないので、欠番にはなりません。</p>
      ) : (
        <p className="muted">
          {slipNumber} を破棄します。番号は欠番にならないよう、破棄済みとして残ります。
          送信済みの明細を直すときは、破棄してから新しい番号で作り直してください。
        </p>
      )}

      <div className="field">
        <label htmlFor="discard_reason">理由（任意）</label>
        <input id="discard_reason" name="reason" type="text" placeholder="金額の誤り など" />
      </div>

      <div className="button-row">
        <Submit label={unnumbered ? '削除する' : '破棄する'} />
        <button type="button" className="button secondary" onClick={() => setOpen(false)}>
          やめる
        </button>
      </div>
    </form>
  )
}
