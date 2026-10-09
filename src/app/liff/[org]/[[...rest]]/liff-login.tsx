'use client'

import { useEffect, useState } from 'react'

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

export function LiffLogin({ liffId, target }: { liffId: string; target: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'working', message: 'LINE で確認しています…' })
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
      const result = (await response.json().catch(() => null)) as { ok: boolean; message?: string } | null
      if (cancelled) return

      if (result?.ok === true) {
        window.location.replace(target)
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
  }, [liffId, target])

  if (phase.kind === 'working') {
    return <p className="muted" role="status">{phase.message}</p>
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
