/**
 * ⚠️ service_role キーを使う Supabase クライアント。RLS を完全に迂回する。
 *
 * ══════════════════════════════════════════════════════════════════════════
 *  このファイルをクライアントコンポーネントから import してはならない。
 *  eslint.config.mjs の no-restricted-imports がビルドエラーにする。
 *  そのルールを外さないこと。
 * ══════════════════════════════════════════════════════════════════════════
 *
 * 【使ってよい場面はこの 4 つだけ】
 *   1. Resend の Webhook 受信（受領請求書の登録・配信イベントの記録）
 *      → ユーザーコンテキストが存在しない
 *   2. Vercel Cron（予約送信・月次集計メール・Sheets 同期）
 *      → 同上
 *   3. 精算の実行
 *      → 経費のステータス更新と精算レコードの作成を 1 トランザクションで行う必要がある
 *   4. 請求書の送信
 *      → ステータス遷移・PDF・送信記録・監査ログを一括で扱う必要がある
 *   5. 監査ログの記録
 *      → authenticated には INSERT を与えていない（記録の改ざんを防ぐため）
 *
 * 【使う場合の義務】
 *   RLS が効かないので、organization_id によるスコープを**必ず自分で書くこと**。
 *   忘れると他組織のデータを操作できてしまう。
 *
 *     ❌ .from('expenses').update(...).eq('id', expenseId)
 *     ✅ .from('expenses').update(...).eq('id', expenseId).eq('organization_id', orgId)
 */

import 'server-only'

import { createClient as createSupabaseClient } from '@supabase/supabase-js'

import type { Database } from './database.types'

let cached: ReturnType<typeof createSupabaseClient<Database>> | null = null

export function createAdminClient() {
  if (cached) return cached

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceRoleKey) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が設定されていません。' +
        ' service_role キーはサーバー環境にのみ設定してください。',
    )
  }

  cached = createSupabaseClient<Database>(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  return cached
}
