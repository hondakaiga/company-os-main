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

import { correctPayslipAction, discardPayslipAction, sendPayslipAction } from '@/modules/payslips/actions'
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
  isCorrection = false,
}: {
  payslipId: string
  recipientName: string
  defaultRecipients: readonly string[]
  isRetry: boolean
  /** 訂正版か（038）。件名に【訂正】が付き、PDF の表題が「（訂正）」になる */
  isCorrection?: boolean
}) {
  const [state, formAction] = useActionState(sendPayslipAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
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

      {isCorrection && (
        <p className="hint">
          訂正版として送ります。メールの件名の頭に【訂正】が付き、PDF の表題は「（訂正）」になります。
          送ると、元の明細は「訂正前」として残ります（本人にも両方が見えます）。
        </p>
      )}

      <Submit label={isRetry ? '再送する' : isCorrection ? '訂正版を本人に送る' : '本人に送る'} />
    </form>
  )
}

export function DiscardPayslipForm({
  payslipId,
  label,
  sent,
  correctable = false,
  isCorrection = false,
}: {
  payslipId: string
  /** 例: 2026年9月分 給与明細書 */
  label: string
  /** 一度でも本人に送ったか */
  sent: boolean
  /** 給与明細書・賞与明細書（「直して送り直す」が使える。038） */
  correctable?: boolean
  /** 訂正版か（038） */
  isCorrection?: boolean
}) {
  const [state, formAction] = useActionState(discardPayslipAction, IDLE)
  const [open, setOpen] = useState(false)
  // 一度も送っていない作りかけは「削除」（一覧からも消える。037）
  const unnumbered = !sent

  if (!open) {
    return (
      <button type="button" className="button danger" onClick={() => setOpen(true)}>
        {unnumbered ? '削除する' : '破棄する'}
      </button>
    )
  }

  return (
    <form data-action-status={state.status} action={formAction} className="confirm-panel stack">
      <input type="hidden" name="payslip_id" value={payslipId} />
      <Messages state={state} />

      {unnumbered ? (
        <p className="muted">
          {isCorrection
            ? 'この作りかけの訂正版を削除します（まだ本人に送っていません）。訂正をやめ、元の明細がいまの明細に戻ります。'
            : 'この作りかけの明細を削除します（まだ本人に送っていません）。'}
        </p>
      ) : (
        <p className="muted">
          {label}を破棄します。本人に送ったものなので、破棄済みとして残ります。
          {correctable
            ? '金額などを直すだけなら、破棄せずに「直して送り直す」を使ってください。破棄は、別の人に送ってしまったときなど、明細そのものを取り消すときに使います。'
            : '送信済みの明細を直すときは、破棄してから作り直して送り直してください。'}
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

/**
 * 送った給与明細書・賞与明細書を直して送り直す（038）。
 * 押すと元の明細を写した訂正版ができ、その編集画面へ移る。元の明細は書き換えない。
 */
export function CorrectPayslipForm({ payslipId }: { payslipId: string }) {
  const [state, formAction] = useActionState(correctPayslipAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="payslip_id" value={payslipId} />
      <Messages state={state} />
      <div className="button-row">
        <Submit label="直して送り直す" />
      </div>
    </form>
  )
}
