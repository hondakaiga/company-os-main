'use client'

import { useEffect, useState } from 'react'

import { EmailLogin } from '@/app/login/login-form'

/**
 * LINE の中でのログイン（画面側）。ADR 0014。
 *
 * 1. LINE の LIFF SDK を読み込んで初期化する
 * 2. LINE から ID トークンを受け取り、サーバーへ送る（/api/auth/line/liff）
 * 3. ログインできたら、行き先の画面へ移る
 *
 * 【SDK は LINE の配信元から読む】
 *   npm の依存を増やさないため（通知・ログインの API を fetch で呼んでいるのと同じ理由）。
 *   LINE が公式に案内している読み込み方である。
 *
 * 【プロフィールは送らない】
 *   LINE の指針どおり、送るのは ID トークンだけ。名前やユーザー ID は
 *   サーバーが LINE に確かめて取り出す。
 *
 * 【まだつないでいない LINE でも、その場で済ませる】（2026-11-01）
 *   以前は「この LINE はまだ連携されていません。Safari や Chrome でログインし、設定から連携してください」
 *   で止まっていた。いまは LINE の中でそのままメールアドレスでログインしてもらい、
 *   続けてこの LINE をつなぐ（/api/line/link）。次からはリッチメニューを押すだけで開く。
 *
 * mode
 *   login     … LINE でログインする（つないでいなければ、メールでログインしてからつなぐ）
 *   link-only … もうログインしているが、この LINE がまだつながっていない。つないでから行き先へ
 *   email     … この会社は LINE でのログインを使っていない。メールでログインしてから行き先へ
 */

const LIFF_SDK_URL = 'https://static.line-scdn.net/liff/edge/2/sdk.js'

interface LiffSdk {
  init(config: { liffId: string }): Promise<void>
  isLoggedIn(): boolean
  isInClient(): boolean
  login(config?: { redirectUri?: string }): void
  getIDToken(): string | null
  openWindow(params: { url: string; external?: boolean }): void
}

declare global {
  interface Window {
    liff?: LiffSdk
  }
}

type Phase =
  | { kind: 'working'; message: string }
  | { kind: 'failed'; message: string; canOpenBrowser: boolean }
  /** メールアドレスでログインしてもらう。idToken があれば、ログインの後にこの LINE をつなぐ */
  | { kind: 'email'; idToken: string | null; reason: 'unlinked' | 'disabled' }

/** この LINE を、いまログインしている人につなぐ。失敗しても行き先へは進む（業務を止めない） */
async function linkThisLine(idToken: string): Promise<void> {
  try {
    await fetch('/api/line/link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
      credentials: 'same-origin',
    })
  } catch {
    // 次に LINE から開いたときに、もう一度つなぐ
  }
}

function loadSdk(): Promise<LiffSdk> {
  if (window.liff !== undefined) return Promise.resolve(window.liff)
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = LIFF_SDK_URL
    script.async = true
    script.onload = () => (window.liff !== undefined ? resolve(window.liff) : reject(new Error('LIFF SDK が見つかりません')))
    script.onerror = () => reject(new Error('LIFF SDK を読み込めませんでした'))
    document.head.appendChild(script)
  })
}

export function LiffLogin({
  liffId,
  target,
  mode = 'login',
}: {
  liffId: string
  target: string
  mode?: 'login' | 'link-only' | 'email'
}) {
  const [phase, setPhase] = useState<Phase>({
    kind: 'working',
    message: mode === 'link-only' ? 'LINE とつないでいます…' : 'LINE で確認しています…',
  })
  const [sdk, setSdk] = useState<LiffSdk | null>(null)

  useEffect(() => {
    let cancelled = false

    async function run(): Promise<void> {
      const liff = await loadSdk()
      await liff.init({ liffId })
      if (cancelled) return
      setSdk(liff)

      // LIFF の URL の後ろにパスが付いていると、LINE はまず入口を開き、
      // init の中で本来の行き先（/liff/<組織>/expenses/new 等）へ移し直す。
      // その途中では何もしない（移った先の画面でもう一度ここが動く）。
      if (new URLSearchParams(window.location.search).has('liff.state')) return

      // LINE の外のブラウザで LIFF の URL を開いた場合は、LINE のログイン画面を通す
      if (!liff.isLoggedIn()) {
        liff.login({ redirectUri: window.location.href })
        return
      }

      const idToken = liff.getIDToken()

      // もうログインしている人: この LINE をつないでから行き先へ
      if (mode === 'link-only') {
        if (idToken !== null) await linkThisLine(idToken)
        if (!cancelled) window.location.replace(target)
        return
      }

      // この会社は LINE でのログインを使わない: メールでログインしてもらい、通知のためにこの LINE をつなぐ
      if (mode === 'email') {
        setPhase({ kind: 'email', idToken, reason: 'disabled' })
        return
      }

      if (idToken === null) {
        setPhase({ kind: 'failed', message: 'LINE から本人確認の情報を受け取れませんでした。管理者にお問い合わせください。', canOpenBrowser: true })
        return
      }

      setPhase({ kind: 'working', message: 'ログインしています…' })
      const response = await fetch('/api/auth/line/liff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        credentials: 'same-origin',
      })
      const result = (await response.json().catch(() => null)) as { ok: boolean; reason?: string; message?: string } | null
      if (cancelled) return

      if (result?.ok === true) {
        window.location.replace(target)
        return
      }
      // まだつないでいない LINE: その場でメールアドレスでログインしてもらい、続けてつなぐ
      if (result?.reason === 'not_linked') {
        setPhase({ kind: 'email', idToken, reason: 'unlinked' })
        return
      }
      setPhase({
        kind: 'failed',
        message: result?.message ?? 'ログインできませんでした。もう一度お試しください。',
        canOpenBrowser: true,
      })
    }

    run().catch((cause: unknown) => {
      if (cancelled) return
      console.error('[liff]', cause)
      setPhase({
        kind: 'failed',
        message: 'LINE の画面を準備できませんでした。電波の良いところでもう一度開くか、ブラウザで開いてください。',
        canOpenBrowser: false,
      })
    })

    return () => {
      cancelled = true
    }
  }, [liffId, target, mode])

  if (phase.kind === 'working') {
    return <p className="muted" role="status">{phase.message}</p>
  }

  if (phase.kind === 'email') {
    const idToken = phase.idToken
    return (
      <>
        <p className="notice" role="status">
          {phase.reason === 'unlinked'
            ? '最初の 1 回だけ、会社に登録したメールアドレスでログインしてください。この LINE ともつながり、次からはここを押すだけで開きます。'
            : '会社に登録したメールアドレスでログインしてください。'}
        </p>
        <EmailLogin
          next={target}
          onSignedIn={async () => {
            if (idToken !== null) await linkThisLine(idToken)
            window.location.replace(target)
          }}
        />
      </>
    )
  }

  const loginUrl = `${window.location.origin}/login?next=${encodeURIComponent(target)}`

  return (
    <>
      <p className="notice error" role="alert">
        {phase.message}
      </p>
      {phase.canOpenBrowser && sdk !== null && sdk.isInClient() ? (
        <button
          type="button"
          className="button"
          onClick={() => sdk.openWindow({ url: loginUrl, external: true })}
        >
          Safari / Chrome で開く
        </button>
      ) : (
        <p>
          <a href={loginUrl}>ログイン画面へ</a>
        </p>
      )}
    </>
  )
}
