'use client'

/**
 * LINE 連携の操作。
 *
 * 【コードは画面に大きく出す】
 *   利用者は PC の画面を見ながら携帯で打つ。小さい字では打ち間違える。
 *   等幅の大きな文字で、桁の区切りを入れずにそのまま出す。
 */

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  issueLinkCodeAction,
  sendLineTestAction,
  unlinkLineAction,
} from '@/modules/line/actions'
import { checkLineLoginAction, createLiffAppAction } from '@/modules/line/login-setup'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

function Submit({ label, secondary = false }: { label: string; secondary?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className={secondary ? 'button secondary' : 'button'} disabled={pending}>
      {pending ? '処理しています…' : label}
    </button>
  )
}

function Message({ state }: { state: ActionResult }) {
  if (state.status === 'idle' || state.message === undefined) return null
  return (
    <p
      className={state.status === 'error' ? 'notice error' : 'notice success'}
      role="status"
      style={{ whiteSpace: 'pre-wrap' }}
    >
      {state.message}
    </p>
  )
}

/**
 * @param basicId 公式アカウントの ID（@xxxx）。あれば「LINE でコードを送る」を出し、
 *                コードを入れた状態でトークを開く（打ち写さなくてよい）（2026-11-01）
 */
export function IssueCodeForm({ code, basicId = null }: { code: string | null; basicId?: string | null }) {
  const [state, formAction] = useActionState(issueLinkCodeAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <Message state={state} />
      {code !== null && (
        <p
          style={{
            fontSize: '2.4rem',
            fontWeight: 700,
            letterSpacing: '0.25em',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            margin: '8px 0',
          }}
        >
          {code}
        </p>
      )}
      {code !== null && basicId !== null && (
        <a
          className="button"
          href={`https://line.me/R/oaMessage/${basicId}/?${code}`}
          target="_blank"
          rel="noreferrer"
        >
          LINE を開いてコードを送る
        </a>
      )}
      <Submit label={code === null ? '連携コードを出す' : 'コードを出し直す'} />
    </form>
  )
}

export function UnlinkForm({ memberId, label }: { memberId: string; label: string }) {
  const [state, formAction] = useActionState(unlinkLineAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction}>
      <Message state={state} />
      <input type="hidden" name="member_id" value={memberId} />
      <Submit label={label} secondary />
    </form>
  )
}

/**
 * 自分宛にテストを 1 通送る（管理者）。
 *
 * 本番のデータを作らずに「本当に届くか」を確かめるための入口。
 * 無料枠を 1 通使うことを、押す前に分かるように書いておく。
 */
export function SendTestForm() {
  const [state, formAction] = useActionState(sendLineTestAction, IDLE)

  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <Message state={state} />
      <Submit label="自分にテスト送信する" secondary />
    </form>
  )
}

/** LIFF アプリを LINE の API で作り、ID を会社設定に保存する（ADR 0014）。 */
export function CreateLiffForm() {
  const [state, formAction] = useActionState(createLiffAppAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <Message state={state} />
      <Submit label="LIFF アプリを作る" />
    </form>
  )
}

/** いまの設定で LINE につながるかを確かめる。設定は変えない。 */
export function CheckLineLoginForm() {
  const [state, formAction] = useActionState(checkLineLoginAction, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <Message state={state} />
      <Submit label="接続を確認する" secondary />
    </form>
  )
}
