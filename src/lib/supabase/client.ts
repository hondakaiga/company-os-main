/**
 * ブラウザ用の Supabase クライアント。
 *
 * 公開キー（旧 anon key）のみを使う。RLS 前提なので公開されても問題ない。
 *
 * 【書き込みに使わないこと】
 *   申請・承認・送信などの更新は必ず Server Action を経由する。
 *   クライアントから直接書き込むと、権限チェックと監査ログを通らない。
 *   このクライアントの用途は、認証（ログイン・ログアウト）と
 *   リアルタイム購読に限る。
 */

import { createBrowserClient } from '@supabase/ssr'

import type { Database } from './database.types'
import { publishableKey, supabaseUrl } from './env'

export function createClient() {
  return createBrowserClient<Database>(supabaseUrl(), publishableKey())
}
