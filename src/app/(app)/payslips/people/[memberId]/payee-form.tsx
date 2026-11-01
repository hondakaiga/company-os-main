'use client'

/**
 * 給与の振込先（041・ADR 0027）。全銀形式の振込データに使う。
 * カナはひらがな・全角で入れても、保存するときに半角カナにする。
 */

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { updatePayeeAccountAction } from '@/modules/payroll/actions'
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABELS, type PayeeAccount } from '@/modules/payroll/domain/zengin'
import { IDLE } from '@/modules/shared/action-result'

function Save() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : '振込先を保存'}
    </button>
  )
}

export function PayeeForm({ memberId, payee }: { memberId: string; payee: PayeeAccount | null }) {
  const [state, formAction] = useActionState(updatePayeeAccountAction, IDLE)
  const error = (field: string): string | undefined => state.fieldErrors?.[`payee_${field}`]
  const input = (field: keyof PayeeAccount, label: string, placeholder: string, mode: 'numeric' | 'text' = 'text') => (
    <div className="field">
      <label htmlFor={`payee_${field}`}>{label}</label>
      <input
        id={`payee_${field}`}
        name={`payee_${field}`}
        type="text"
        inputMode={mode}
        defaultValue={payee?.[field] ?? ''}
        placeholder={placeholder}
        autoComplete="off"
        aria-invalid={error(field) !== undefined}
      />
    </div>
  )
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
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
      {/* コードは短いので、スマホでも名前と横に並べる */}
      <div className="field-row pair-row">
        {input('bankCode', '銀行コード', '0001', 'numeric')}
        {input('bankName', '銀行名（カナ）', 'ミズホ')}
      </div>
      <div className="field-row pair-row">
        {input('branchCode', '支店コード', '001', 'numeric')}
        {input('branchName', '支店名（カナ）', 'トウキョウエイギョウブ')}
      </div>
      <div className="field-row pair-row">
        <div className="field">
          <label htmlFor="payee_accountType">預金の種類</label>
          <select id="payee_accountType" name="payee_accountType" defaultValue={payee?.accountType ?? 'ordinary'}>
            {ACCOUNT_TYPES.map((value) => (
              <option key={value} value={value}>
                {ACCOUNT_TYPE_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        {input('accountNumber', '口座番号（7 桁まで）', '1234567', 'numeric')}
      </div>
      {input('holderKana', '口座名義（カナ）', 'ヤマダ タロウ')}
      <p className="hint">
        通帳・キャッシュカードのとおりに入れます（銀行コードは 4 桁、支店コードは 3 桁）。カナはひらがな・全角でも、保存するときに振込データで使える半角カナに直します。
        すべて空にして保存すると、振込先を消します。
      </p>
      <div className="button-row">
        <Save />
      </div>
    </form>
  )
}
