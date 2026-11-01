'use client'

/**
 * 源泉徴収票の受け取り方（電子交付への同意。041・ADR 0027）。
 * 会社が源泉徴収票を電子で渡すには、使う方法の種類と内容を示して、本人の承諾を先に得る（所得税法 226 条 4 項・施行令 353 条）。
 * 承諾した後も、本人が書面を求めたら書面で渡す。承諾はいつでもやめられる（国税庁「源泉徴収票等の電子交付に係る Q&A」問 1・6・15）。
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

export function ConsentForm({
  year,
  consented,
  deadline,
}: {
  year: number
  consented: boolean
  /** 交付の期限（例: 2027年2月1日。翌年 1 月 31 日、土日なら翌月曜） */
  deadline: string
}) {
  const [state, formAction] = useActionState(setYearEndConsentAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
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
        <dl className="kv consent-terms">
          <dt>書類</dt>
          <dd>{year}年分の給与所得の源泉徴収票</dd>
          <dt>受け取り方</dt>
          <dd>会社が PDF ファイルをこの画面（給与明細）に出し、ご自身で開いて保存します</dd>
          <dt>時期</dt>
          <dd>年末調整の後、{deadline}までに出します</dd>
        </dl>
        <p className="hint">
          「この画面で受け取る」を選ぶと、上の方法で受け取ることに承諾したことになります（電子交付への承諾）。
          承諾した後でも、紙がほしいときは会社に言えば紙でも受け取れます。「紙で受け取る」に戻せば、次からは紙で渡されます。
        </p>
      </fieldset>
      <div className="button-row">
        <Save />
      </div>
    </form>
  )
}
