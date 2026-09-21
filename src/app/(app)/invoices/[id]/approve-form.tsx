'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { approveInvoiceAction, discardInvoiceAction, recoverStuckInvoiceAction } from '@/modules/invoices/actions'
import { IDLE } from '@/modules/shared/action-result'

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 送信する / 予約を承認（docs/ui-rules.md 2-5：最も事故が起きやすい画面）。
 *
 * - 送信先を大きく表示し、ここで修正できる
 * - 押す前に「誰に・どの番号を・いくら」送るかを確認ダイアログで具体的に示す
 * - 押した瞬間にボタンを無効化する（ただし二重送信を防ぐ本体は DB）
 */
export function ApproveForm({
  invoiceId,
  invoiceNumber,
  partnerName,
  total,
  defaultRecipients,
  defaultCc,
  isRetry,
  defaultMode,
  defaultDate,
  defaultTime,
  requestedLabel,
}: {
  invoiceId: string
  invoiceNumber: string
  partnerName: string
  total: number
  defaultRecipients: string[]
  defaultCc: string[]
  isRetry: boolean
  /** 作成者の希望（送信タイミング）。 */
  defaultMode: 'now' | 'schedule'
  defaultDate: string
  defaultTime: string
  /** 作成者が予約を希望した日時（表示用）。希望がなければ null。 */
  requestedLabel: string | null
}) {
  const [state, formAction] = useActionState(approveInvoiceAction, IDLE)
  const [recipients, setRecipients] = useState(defaultRecipients.join('\n'))
  const [cc, setCc] = useState(defaultCc.join(', '))
  const [mode, setMode] = useState<'now' | 'schedule'>(isRetry ? 'now' : defaultMode)
  const [date, setDate] = useState(defaultDate)
  const [time, setTime] = useState(defaultTime)

  const addresses = recipients
    .split(/[\n,、，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')

  const ccAddresses = cc
    .split(/[\n,、，;\s]+/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  const ccNote = ccAddresses.length > 0 ? `\nCC: ${ccAddresses.join(', ')}` : ''

  const confirmation =
    (mode === 'now'
      ? `「${partnerName}（${addresses.join(', ')}）」に請求書 ${invoiceNumber}（${YEN.format(total)} 円）を今すぐ送信します。\n送信後は内容を変更できません。`
      : `「${partnerName}（${addresses.join(', ')}）」への請求書 ${invoiceNumber}（${YEN.format(total)} 円）を、${date.replaceAll('-', '/')} ${time} に送信する予約を承認します。\n予約時刻までは「修正」「破棄」で取り消せます。`) + ccNote

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="invoice_id" value={invoiceId} />
      <input type="hidden" name="mode" value={mode} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status" style={{ whiteSpace: 'pre-wrap' }}>
          {state.message}
        </p>
      )}

      <div className="field">
        <label htmlFor="recipients">送信先メールアドレス（1 行に 1 件）</label>
        <div className="recipient-box" aria-live="polite">
          {addresses.length > 0 ? addresses.join(', ') : '（未入力）'}
        </div>
        <textarea id="recipients" name="recipients" rows={2} value={recipients} onChange={(event) => setRecipients(event.target.value)} />
        <p className="hint">取引先マスタの宛先を初期値にしています。この請求書だけ変える場合はここで直してください。</p>
      </div>

      <div className="field">
        <label htmlFor="cc">CC</label>
        <input id="cc" name="cc" type="text" value={cc} onChange={(event) => setCc(event.target.value)} />
        <p className="hint">取引先マスタの CC を初期値にしています。複数あるときはカンマで区切ります。空欄なら CC なしで送ります。</p>
      </div>

      {!isRetry && requestedLabel !== null && (
        <p className="notice">作成者は <strong>{requestedLabel}</strong> の予約送信を希望しています。</p>
      )}

      {!isRetry && (
        <div className="field">
          <span className="segmented" role="group" aria-label="送信のタイミング">
            <button type="button" aria-pressed={mode === 'now'} onClick={() => setMode('now')}>
              今すぐ送信
            </button>
            <button type="button" aria-pressed={mode === 'schedule'} onClick={() => setMode('schedule')}>
              日時を予約
            </button>
          </span>
        </div>
      )}

      {mode === 'schedule' && (
        <div className="button-row">
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="schedule_date">送信日</label>
            <input id="schedule_date" name="schedule_date" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="schedule_time">時刻（日本時間）</label>
            <input id="schedule_time" name="schedule_time" type="time" step={300} value={time} onChange={(event) => setTime(event.target.value)} />
          </div>
        </div>
      )}

      <ConfirmButton
        label={isRetry ? '再送する' : mode === 'now' ? '確認して送信する' : '確認して予約を承認'}
        confirmation={confirmation}
        disabled={addresses.length === 0}
      />
    </form>
  )
}

function ConfirmButton({ label, confirmation, disabled }: { label: string; confirmation: string; disabled: boolean }) {
  const { pending } = useFormStatus()

  return (
    <button
      type="submit"
      className="button"
      disabled={pending || disabled}
      onClick={(event) => {
        if (!window.confirm(confirmation)) event.preventDefault()
      }}
    >
      {pending ? '処理しています…' : label}
    </button>
  )
}

export function DiscardForm({ invoiceId, invoiceNumber }: { invoiceId: string; invoiceNumber: string }) {
  const [state, formAction] = useActionState(discardInvoiceAction, IDLE)

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="invoice_id" value={invoiceId} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <div className="field">
        <label htmlFor="reason">破棄の理由（任意）</label>
        <input id="reason" name="reason" type="text" placeholder="例: 金額の誤り" />
      </div>

      <DiscardButton invoiceNumber={invoiceNumber} />
    </form>
  )
}

function DiscardButton({ invoiceNumber }: { invoiceNumber: string }) {
  const { pending } = useFormStatus()

  return (
    <button
      type="submit"
      className="button danger"
      disabled={pending}
      onClick={(event) => {
        const ok = window.confirm(
          `請求書 ${invoiceNumber} を破棄します。\n番号は欠番にならないよう「破棄済み」として残り、元に戻せません。`,
        )
        if (!ok) event.preventDefault()
      }}
    >
      {pending ? '処理しています…' : '破棄する'}
    </button>
  )
}

/** 「送信中」のまま止まった請求書を、送信記録に基づいて戻す。 */
export function RecoverForm({ invoiceId }: { invoiceId: string }) {
  const [state, formAction] = useActionState(recoverStuckInvoiceAction, IDLE)

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="invoice_id" value={invoiceId} />
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}
      <RecoverButton />
    </form>
  )
}

function RecoverButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '確認しています…' : '送信状況を確認する'}
    </button>
  )
}
