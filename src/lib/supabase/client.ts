/**
 * ブラウザ用の Supabase クライアント。
 *
 * anon key のみを使う。RLS 前提なので公開されても問題ない。
 *
 * 【書き込みに使わないこと】
 *   申請・承認・送信などの更新は必ず Server Action を経由する。
 *   クライアントから直接書き込むと、権限チェックと監査ログを通らない。
 *   このクライアントの用途は、認証（ログイン・ログアウト）と
 *   リアルタイム購読に限る。
 */

import { createBrowserClient } from '@supabase/ssr'

import type { Database } from './database.types'

export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!url || !anonKey) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY が設定されていません')
  }

  return createBrowserClient<Database>(url, anonKey)
}
