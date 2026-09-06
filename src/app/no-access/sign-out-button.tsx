'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { createClient } from '@/lib/supabase/client'

export function SignOutButton({ label = 'ログアウト' }: { label?: string }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)

  async function signOut() {
    setPending(true)

    const supabase = createClient()
    await supabase.auth.signOut()

    router.replace('/login')
    // Server Component のキャッシュを捨てる。
    // これをしないと、ログアウト後に前のユーザーの画面が一瞬見えることがある。
    router.refresh()
  }

  return (
    <button type="button" className="button secondary" onClick={signOut} disabled={pending}>
      {pending ? 'ログアウトしています…' : label}
    </button>
  )
}
