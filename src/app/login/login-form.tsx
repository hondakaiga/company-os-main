'use client'

import { useState } from 'react'

import { createClient } from '@/lib/supabase/client'

export function LoginForm({ next }: { next: string }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function signIn() {
    setPending(true)
    setError(null)

    try {
      const supabase = createClient()
      const callback = new URL('/auth/callback', window.location.origin)
      callback.searchParams.set('next', next)

      const { error: signInError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: callback.toString(),
          // アカウント選択画面を毎回出す。
          // 個人と会社の Google アカウントを併用している人が
          // 意図せず個人アカウントでログインするのを防ぐ。
          queryParams: { prompt: 'select_account' },
        },
      })

      if (signInError) {
        setError(signInError.message)
        setPending(false)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'ログインを開始できませんでした')
      setPending(false)
    }
  }

  return (
    <>
      {error !== null && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      <button type="button" className="button" onClick={signIn} disabled={pending}>
        {pending ? 'ログイン画面へ移動しています…' : 'Google でログイン'}
      </button>
    </>
  )
}
