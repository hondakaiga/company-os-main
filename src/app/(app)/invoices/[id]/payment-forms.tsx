'use client'

/**
 * 入金の記録と取り消し（022）。
 *
 * 【取り消しに理由を必ず書かせる】
 *   入金の記録は通帳と突き合わせた記録なので、黙って消えると後から説明できない。
 *   行は残し、なぜ取り消したのかを添えて履歴に出す。
 *
 * 【金額を直す経路を作らない】
 *   「取り消して、正しい内容でもう 1 件記録する」に一本化する。
 *   直せるようにすると、記録した時点の内容が後からすり替わる。
 */

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  recordInvoicePaymentAction,
  voidInvoicePaymentAction,
} from '@/modules/invoices/actions'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

const YEN = new Intl.NumberFormat('ja-JP')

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

export function RecordPaymentForm({
  invoiceId,
  outstanding,
  today,
}: {
  invoiceId: string
  /** 残額。初期値に入れておくと、全額入金のときに何も打たずに済む。 */
  outstanding: number
  /** JST の今日（'YYYY-MM-DD'）。入金日の初期値と上限に使う。 */
  today: string
}) {
  const [state, formAction] = useActionState(recordInvoicePaymentAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="invoice_id" value={invoiceId} />
      <Messages state={state} />

      <div className="button-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="paid_on">入金日</label>
          <input id="paid_on" name="paid_on" type="date" defaultValue={today} max={today} required />
          <p className="hint">通帳に入った日を入れてください。</p>
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="amount">入金額（円）</label>
          <input
            id="amount"
            name="amount"
            type="text"
            inputMode="numeric"
            defaultValue={String(outstanding)}
            required
          />
          <p className="hint">残額は {YEN.format(outstanding)} 円です。</p>
        </div>
      </div>

      <div className="button-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="method">入金方法（任意）</label>
          <input id="method" name="method" type="text" placeholder="振込 / 現金 など" />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="note">メモ（任意）</label>
          <input id="note" name="note" type="text" placeholder="振込手数料 440 円が引かれている など" />
        </div>
      </div>

      <Submit label="入金を記録する" />
    </form>
  )
}

export function VoidPaymentForm({
  invoiceId,
  paymentId,
  paidOn,
  amount,
}: {
  invoiceId: string
  paymentId: string
  paidOn: string
  amount: number
}) {
  const [state, formAction] = useActionState(voidInvoicePaymentAction, IDLE)
  const [open, setOpen] = useState(false)

  if (!open) {
    return (
      <button type="button" className="button secondary" onClick={() => setOpen(true)}>
        取り消す
      </button>
    )
  }

  return (
    <form data-action-status={state.status} action={formAction} className="confirm-panel stack">
      <input type="hidden" name="invoice_id" value={invoiceId} />
      <input type="hidden" name="payment_id" value={paymentId} />
      <Messages state={state} />

      <p className="muted">
        {paidOn} の {YEN.format(amount)} 円の記録を取り消します。記録は履歴として残ります。
      </p>

      <div className="field">
        <label htmlFor={`void_reason_${paymentId}`}>取り消す理由</label>
        <input
          id={`void_reason_${paymentId}`}
          name="void_reason"
          type="text"
          placeholder="金額の入力間違い など"
          required
        />
      </div>

      <div className="button-row">
        <Submit label="取り消す" />
        <button type="button" className="button secondary" onClick={() => setOpen(false)}>
          やめる
        </button>
      </div>
    </form>
  )
}
