'use client'

/**
 * 源泉徴収票の受け取り方（電子交付への同意。041・ADR 0027）。
 * 会社が源泉徴収票を電子で渡すには、本人の同意が先に要る（所得税法 226 条 4 項）。同意はいつでもやめられる。
 */

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import { setYearEndConsentAction } from '@/modules/payroll/year-end-self-actions'
import { IDLE } from '@/modules/shared/action-result'

function Save() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '保存しています…' : '受け取り方を保存'}
    </button>
  )
}

export function ConsentForm({ year, consented }: { year: number; consented: boolean }) {
  const [state, formAction] = useActionState(setYearEndConsentAction, IDLE)
  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="year" value={year} />
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}
      <fieldset className="field">
        <legend>源泉徴収票の受け取り方</legend>
        <label className="radio">
          <input type="radio" name="consent" value="yes" defaultChecked={consented} />
          この画面で受け取る（PDF）
        </label>
        <label className="radio">
          <input type="radio" name="consent" value="no" defaultChecked={!consented} />
          紙で受け取る
        </label>
        <p className="hint">
          「この画面で受け取る」を選ぶと、会社が源泉徴収票を PDF で出し、「給与明細」の画面から開けるようになります（電子交付への同意）。
          あとから紙に戻すこともできます。
        </p>
      </fieldset>
      <div className="button-row">
        <Save />
      </div>
    </form>
  )
}
