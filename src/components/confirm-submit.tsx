'use client'

import { useState } from 'react'
import { useFormStatus } from 'react-dom'

/**
 * 取り返しのつかない操作（送信・精算・却下など）の確認つき送信ボタン。
 *
 * 【なぜブラウザの confirm() を使わないか】
 *   window.confirm はページの処理を完全に止めるため、環境によっては
 *   ダイアログが表示されないまま操作が進まなくなる（実際に請求書の送信が
 *   ここで止まり、サーバーへリクエストが届かない事故が起きた）。
 *   画面内に確認パネルを出せば、どの環境でも同じように動き、
 *   「誰に・何を・いくら」を目で確かめてから押せる。
 *
 * 【使い方】
 *   <form action={formAction}> の中に置く。押すと確認パネルに変わり、
 *   そこで初めて type="submit" のボタンが現れる。
 */
export function ConfirmSubmit({
  label,
  confirmLabel,
  pendingLabel,
  confirmation,
  disabled = false,
  danger = false,
  secondary = false,
  name,
  value,
}: {
  /** 最初に見えるボタンの文言。 */
  label: string
  /** 確認パネルで実行するボタンの文言。 */
  confirmLabel: string
  /** 送信中の文言。 */
  pendingLabel: string
  /** 確認パネルに出す本文。改行はそのまま表示する。 */
  confirmation: string
  disabled?: boolean
  danger?: boolean
  /** 最初のボタンを控えめな見た目にする（主な操作のボタンと並ぶとき）。確認パネルの実行ボタンは変えない */
  secondary?: boolean
  /** 送信する値を formData に載せたいとき（どのボタンで送ったかを区別する場合）。 */
  name?: string
  value?: string
}) {
  const [asking, setAsking] = useState(false)
  const { pending } = useFormStatus()
  const buttonClass = danger ? 'button danger' : 'button'

  if (!asking) {
    return (
      <button
        type="button"
        className={secondary && !danger ? 'button secondary' : buttonClass}
        disabled={disabled || pending}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    )
  }

  return (
    <div className="confirm-panel" role="group" aria-label="操作の確認">
      <p className="confirm-text">{confirmation}</p>
      <div className="button-row">
        <button type="submit" className={buttonClass} disabled={pending} name={name} value={value}>
          {pending ? pendingLabel : confirmLabel}
        </button>
        <button type="button" className="button secondary" disabled={pending} onClick={() => setAsking(false)}>
          やめる
        </button>
      </div>
    </div>
  )
}
