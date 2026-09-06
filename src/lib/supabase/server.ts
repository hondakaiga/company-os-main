/**
 * Server Component / Server Action / Route Handler 用の Supabase クライアント。
 *
 * anon key + ユーザーの Cookie を使うため、**RLS がそのまま効く**。
 * 通常の読み書きはすべてこちらを使うこと。
 *
 * RLS を迂回する必要がある処理（Webhook・Cron・精算・請求書送信）だけが
 * lib/supabase/admin.ts を使う。
 */

import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

import type { Database } from './database.types'

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`環境変数 ${name} が設定されていません`)
  return value
}

export async function createClient() {
  const cookieStore = await cookies()

  return createServerClient<Database>(
    requireEnv('NEXT_PUBLIC_SUPABASE_URL'),
    requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options)
            }
          } catch {
            // Server Component からは Cookie を書けない。
            // セッションの更新は middleware が行うため、ここでの失敗は無視してよい。
          }
        },
      },
    },
  )
}
