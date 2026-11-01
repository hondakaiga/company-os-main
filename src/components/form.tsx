'use client'

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { IDLE, type ActionResult } from '@/modules/shared/action-result'

/**
 * Server Action を呼ぶフォームの共通ラッパ。
 *
 * 送信中の状態表示と、成功・失敗メッセージの表示をまとめて扱う。
 * 個々のフォームがそれぞれ状態管理を書かなくて済むようにするためのもの。
 */
export function Form({
  action,
  children,
  submitLabel = '保存する',
  description,
  secondary = false,
}: {
  action: (previous: ActionResult, formData: FormData) => Promise<ActionResult>
  children: React.ReactNode
  submitLabel?: string
  description?: string
  /** 送信ボタンを控えめな見た目にする（主な操作のボタンと並ぶとき。例: 無効にする） */
  secondary?: boolean
}) {
  const [state, formAction] = useActionState(action, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      {description !== undefined && <p className="muted">{description}</p>}

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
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

      {children}

      <SubmitButton label={submitLabel} secondary={secondary} />
    </form>
  )
}

function SubmitButton({ label, secondary }: { label: string; secondary: boolean }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className={secondary ? 'button secondary' : 'button'} disabled={pending}>
      {pending ? '保存しています…' : label}
    </button>
  )
}

/** ラベル付きの入力欄。 */
export function Field({
  label,
  name,
  hint,
  required = false,
  children,
}: {
  label: string
  name: string
  hint?: string
  required?: boolean
  children?: React.ReactNode
}) {
  return (
    <div className="field">
      <label htmlFor={name}>
        {label}
        {required && <span className="required"> ※必須</span>}
      </label>
      {children}
      {hint !== undefined && (
        <p className="hint" id={`${name}-hint`}>
          {hint}
        </p>
      )}
    </div>
  )
}

export function TextInput({
  name,
  defaultValue,
  type = 'text',
  placeholder,
  required = false,
  hint,
}: {
  name: string
  defaultValue?: string | number | null
  type?: 'text' | 'email' | 'number' | 'tel' | 'date'
  placeholder?: string
  required?: boolean
  hint?: boolean
}) {
  return (
    <input
      id={name}
      name={name}
      type={type}
      defaultValue={defaultValue ?? ''}
      placeholder={placeholder}
      required={required}
      aria-describedby={hint === true ? `${name}-hint` : undefined}
    />
  )
}

export function TextArea({
  name,
  defaultValue,
  rows = 4,
  placeholder,
}: {
  name: string
  defaultValue?: string | null
  rows?: number
  placeholder?: string
}) {
  return (
    <textarea id={name} name={name} rows={rows} defaultValue={defaultValue ?? ''} placeholder={placeholder} />
  )
}

export function Select({
  name,
  defaultValue,
  options,
}: {
  name: string
  defaultValue?: string | null
  options: ReadonlyArray<{ value: string; label: string }>
}) {
  return (
    <select id={name} name={name} defaultValue={defaultValue ?? ''}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

export function Checkbox({
  name,
  label,
  defaultChecked = false,
}: {
  name: string
  label: string
  defaultChecked?: boolean
}) {
  return (
    <div className="field checkbox">
      <input id={name} name={name} type="checkbox" value="on" defaultChecked={defaultChecked} />
      <label htmlFor={name}>{label}</label>
    </div>
  )
}
