'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  dismissReceivedInvoiceAction,
  markReceivedInvoicePaidAction,
  restoreReceivedInvoiceAction,
  saveReceivedInvoiceAction,
  unconfirmReceivedInvoiceAction,
} from '@/modules/received-invoices/actions'
import { DISMISS_REASON_MAX } from '@/modules/received-invoices/domain/received-invoice'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

function Messages({ state }: { state: ActionResult }) {
  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status" style={{ whiteSpace: 'pre-wrap' }}>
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

function Submit({ label, name, value, secondary = false }: { label: string; name?: string; value?: string; secondary?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" name={name} value={value} className={secondary ? 'button secondary' : 'button'} disabled={pending}>
      {pending ? '処理しています…' : label}
    </button>
  )
}

export interface EditValues {
  id: string
  partnerId: string | null
  issuerName: string | null
  invoiceNumber: string | null
  amount: number | null
  issueDate: string | null
  dueDate: string | null
  note: string | null
}

/** 未確認の請求書の内容を直し、確認済にする（admin 以上）。 */
export function EditForm({
  values,
  partners,
}: {
  values: EditValues
  partners: ReadonlyArray<{ id: string; name: string }>
}) {
  const [state, formAction] = useActionState(saveReceivedInvoiceAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="id" value={values.id} />
      <Messages state={state} />

      <div className="field">
        <label htmlFor="partner_id">取引先</label>
        <select id="partner_id" name="partner_id" defaultValue={values.partnerId ?? ''}>
          <option value="">（取引先マスタにない／まだ選ばない）</option>
          {partners.map((partner) => (
            <option key={partner.id} value={partner.id}>
              {partner.name}
            </option>
          ))}
        </select>
        <p className="hint">取引先マスタにない場合は、下の「発行元の名前」に入力してください。</p>
      </div>

      <div className="field">
        <label htmlFor="issuer_name">発行元の名前（請求書に書かれている名前）</label>
        <input id="issuer_name" name="issuer_name" type="text" defaultValue={values.issuerName ?? ''} />
      </div>

      <div className="button-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="invoice_number">請求書番号</label>
          <input id="invoice_number" name="invoice_number" type="text" defaultValue={values.invoiceNumber ?? ''} />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="amount">金額（税込・円）</label>
          <input id="amount" name="amount" type="text" inputMode="numeric" defaultValue={values.amount ?? ''} />
        </div>
      </div>

      <div className="button-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="issue_date">請求日</label>
          <input id="issue_date" name="issue_date" type="date" defaultValue={values.issueDate ?? ''} />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="due_date">支払期日</label>
          <input id="due_date" name="due_date" type="date" defaultValue={values.dueDate ?? ''} />
        </div>
      </div>

      <div className="field">
        <label htmlFor="note">備考</label>
        <textarea id="note" name="note" rows={2} defaultValue={values.note ?? ''} />
      </div>

      <div className="button-row">
        <Submit label="確認済にする" name="intent" value="confirm" />
        <Submit label="保存だけする" name="intent" value="save" secondary />
      </div>
      <p className="hint">
        「確認済にする」は、左の原本と金額・支払期日が一致していることを確かめてから押してください。確認した人と日時が記録されます。
      </p>
    </form>
  )
}

/** 確認済・支払済の請求書の備考だけを直す。 */
export function NoteForm({ id, note }: { id: string; note: string | null }) {
  const [state, formAction] = useActionState(saveReceivedInvoiceAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <Messages state={state} />
      <div className="field">
        <label htmlFor="note">備考</label>
        <textarea id="note" name="note" rows={2} defaultValue={note ?? ''} />
      </div>
      <Submit label="備考を保存" secondary />
    </form>
  )
}

export function PaidForm({ id, defaultDate }: { id: string; defaultDate: string }) {
  const [state, formAction] = useActionState(markReceivedInvoicePaidAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <Messages state={state} />
      <div className="button-row">
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="paid_on">支払日</label>
          <input id="paid_on" name="paid_on" type="date" defaultValue={defaultDate} required />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="payment_method">支払方法（任意）</label>
          <input id="payment_method" name="payment_method" type="text" placeholder="例: 振込" />
        </div>
      </div>
      <Submit label="支払済にする" />
      <p className="hint">支払済にすると、備考以外は変更できなくなります。</p>
    </form>
  )
}

export function UnconfirmForm({ id }: { id: string }) {
  const [state, formAction] = useActionState(unconfirmReceivedInvoiceAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <Messages state={state} />
      <Submit label="確認を取り消して修正する" secondary />
    </form>
  )
}

/**
 * 請求書ではないメールを一覧から外す（admin 以上・未確認のものだけ）。
 *
 * 削除ではない。理由を残して一覧から外すだけで、いつでも戻せる。
 */
export function DismissForm({ id }: { id: string }) {
  const [state, formAction] = useActionState(dismissReceivedInvoiceAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <Messages state={state} />
      <div className="field">
        <label htmlFor="dismiss_reason">
          対象外にする理由 <span className="required">※必須</span>
        </label>
        <input
          id="dismiss_reason"
          name="dismiss_reason"
          type="text"
          maxLength={DISMISS_REASON_MAX}
          placeholder="例: 広告メールのため"
          required
        />
        <p className="hint">
          あとから見た人が判断を確かめられるように残します。削除ではないので、間違えても戻せます。
        </p>
      </div>
      <Submit label="対象外にする" secondary />
    </form>
  )
}

/** 対象外にしたものを戻す。 */
export function RestoreForm({ id }: { id: string }) {
  const [state, formAction] = useActionState(restoreReceivedInvoiceAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <Messages state={state} />
      <Submit label="対象外から戻す" secondary />
    </form>
  )
}
