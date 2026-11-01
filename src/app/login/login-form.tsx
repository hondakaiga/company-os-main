'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

import { useStoredValue, writeStored } from '@/lib/stored-value'
import { safeNextPath } from '@/modules/line/domain/login'

import { requestLoginCode, signInWithLoginCode } from './actions'

/** 送り直せるまでの秒数。サーバー側の決まり（1 分に 1 回）と合わせる */
const RESEND_SECONDS = 60

/** 前回ログインしたアドレスを端末に覚えておく（次から入れ直さなくて済むように）（2026-11-01） */
const EMAIL_KEY = 'rakumy.loginEmail'

/** 同一オリジン内のパスだけを移動先にする（オープンリダイレクトを防ぐ）。LINE ログインと同じ確かめ方 */
function safePath(next: string): string {
  return safeNextPath(next)
}

/**
 * ログイン画面のフォーム。ログインはメールアドレス（届いたコード）で行う。
 * LINE でのログインは page.tsx がボタンを出す（使う会社だけ）。
 *
 * Google のボタンは置かない（2026-10-22 利用者の指示「メール入力と LINE の二つに絞る」）。
 */
export function LoginForm({ next }: { next: string }) {
  return <EmailLogin next={next} />
}

/**
 * メールアドレスでログイン（ADR 0016）。
 * アドレスを入れて「コードを送る」→ 届いた 6 桁を入れて「ログイン」。
 *
 * 手間を減らすため（2026-11-01）:
 *   - 前回のアドレスを端末に覚えておき、最初から入れておく
 *   - コードの欄にはすぐ入力できるようにする（タップしなくてよい）
 *   - 6 桁そろったら、ボタンを押さなくてもログインする
 *
 * @param onSignedIn ログインできた後の動き。省略すると next の画面を開く（LINE の中では、続けて LINE をつなぐ）
 */
export function EmailLogin({ next, onSignedIn }: { next: string; onSignedIn?: () => Promise<void> | void }) {
  const [step, setStep] = useState<'email' | 'code'>('email')
  // 入れ直すまでは、前回のアドレス（端末に覚えたもの）を出しておく
  const storedEmail = useStoredValue(EMAIL_KEY, '')
  const [typedEmail, setEmail] = useState<string | null>(null)
  const email = typedEmail ?? storedEmail
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const signingIn = useRef(false)

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [cooldown])

  async function sendCode(event?: FormEvent) {
    event?.preventDefault()
    setPending(true)
    setError(null)
    try {
      const result = await requestLoginCode(email)
      if (!result.ok) {
        setError(result.message)
        return
      }
      setStep('code')
      setCode('')
      setCooldown(RESEND_SECONDS)
    } catch {
      setError('コードを送れませんでした。少し時間をおいてからもう一度お試しください。')
    } finally {
      setPending(false)
    }
  }

  async function signIn(event?: FormEvent, value: string = code) {
    event?.preventDefault()
    // 6 桁で自動送信したときと、ボタンを押したときが重ならないように
    if (signingIn.current) return
    signingIn.current = true
    setPending(true)
    setError(null)
    try {
      const result = await signInWithLoginCode(email, value)
      if (!result.ok) {
        setError(result.message)
        setPending(false)
        signingIn.current = false
        return
      }
      writeStored(EMAIL_KEY, email.trim())
      if (onSignedIn !== undefined) {
        await onSignedIn()
        return
      }
      // Cookie に書かれたセッションで画面を開き直す
      window.location.assign(safePath(next))
    } catch {
      setError('ログインできませんでした。少し時間をおいてからもう一度お試しください。')
      setPending(false)
      signingIn.current = false
    }
  }

  if (step === 'email') {
    return (
      <form className="stack" onSubmit={sendCode}>
        {error !== null && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="field">
          <label htmlFor="login-email">メールアドレス</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="例: taro@example.co.jp"
          />
        </div>
        <button type="submit" className="button login-full" disabled={pending || email.trim() === ''}>
          {pending ? '送っています…' : 'メールにコードを送る'}
        </button>
      </form>
    )
  }

  return (
    <form className="stack" onSubmit={(event) => void signIn(event)}>
      <p className="notice">
        <strong>{email}</strong> が登録されていれば、6 桁のコードを送りました。メールに届いたコードを入力してください。
      </p>
      <p className="hint">
        通常は数秒で届きます。見当たらないときは、メールのアプリを開き、画面を下に引いて受信を更新してください
        （スマホのメールのアプリは、会社のメールを数分おきにしか見に行かない設定のことがあります）。迷惑メールのフォルダも確かめてください。
        送り直すと前のコードは使えなくなるため、いちばん新しいメールのコードを入れてください。
      </p>
      {error !== null && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="field">
        <label htmlFor="login-code">届いたコード</label>
        <input
          id="login-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={12}
          required
          value={code}
          autoFocus
          onChange={(event) => {
            const value = event.target.value
            setCode(value)
            // 6 桁そろったらそのままログインする（全角の数字や空白が混じっていても数字だけで数える）
            const digits = value.normalize('NFKC').replace(/\D/g, '')
            if (digits.length === 6) void signIn(undefined, value)
          }}
          placeholder="6 桁の数字"
        />
      </div>
      <button type="submit" className="button login-full" disabled={pending || code.trim() === ''}>
        {pending ? '確かめています…' : 'ログイン'}
      </button>
      <div className="button-row">
        <button type="button" className="button secondary" onClick={() => sendCode()} disabled={pending || cooldown > 0}>
          {cooldown > 0 ? `コードを送り直す（${cooldown} 秒後）` : 'コードを送り直す'}
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            setStep('email')
            setError(null)
          }}
          disabled={pending}
        >
          アドレスを入れ直す
        </button>
      </div>
    </form>
  )
}
