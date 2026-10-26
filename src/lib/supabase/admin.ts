/**
 * ⚠️ 秘密キー（旧 service_role）を使う Supabase クライアント。RLS を完全に迂回する。
 *
 * ══════════════════════════════════════════════════════════════════════════
 *  このファイルをクライアントコンポーネントから import してはならない。
 *  eslint.config.mjs の no-restricted-imports がビルドエラーにする。
 *  そのルールを外さないこと。
 * ══════════════════════════════════════════════════════════════════════════
 *
 * 【使ってよい場面はこれだけ】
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
 *   6. LINE でのログイン（src/modules/line/login.ts、ADR 0014）
 *      → ログイン前は RLS の下で何も読めず、セッションも管理用 API でしか作れない。
 *        LINE が本物と確かめた ID トークンを受け取った後だけ使う
 *   7. メールアドレスとコードでのログイン（src/modules/auth/email-login.ts、ADR 0016）
 *      → ログイン前は RLS の下で何も読めず、コードも管理用 API でしか発行できない。
 *        入力されたアドレスで絞った行だけを読む
 *   8. 招待済みメンバーへの紐付け（src/modules/auth/link-membership.ts）
 *      → 本人確認に成功した直後だけ使う。まだ誰にも紐付いていないメンバーだけを書き換える
 *   9. ログイン画面の会社名（src/modules/organizations/login-name.ts）
 *      → ログイン前は何も読めない。利用中の会社が 1 社だけのときに、その名前だけを読む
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
import { secretKey, supabaseUrl } from './env'

let cached: ReturnType<typeof createSupabaseClient<Database>> | null = null

export function createAdminClient() {
  if (cached) return cached

  cached = createSupabaseClient<Database>(supabaseUrl(), secretKey(), {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  return cached
}
