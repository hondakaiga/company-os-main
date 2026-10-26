/**
 * ログイン画面に出す会社名（2026-10-26 利用者の指示「会社名は出してください」）。
 *
 * 【どの会社の名前を出すか】
 *   顧客ごとに環境を別建てする（CLAUDE.md 1 章）ので、普通は 1 つの環境に会社は 1 社だけ。
 *   利用中の会社がちょうど 1 社のときだけ、その名前を出す。
 *   2 社以上ある環境（試験用など）では、ログイン前にはどの会社か分からないので出さない。
 *
 * 【ログイン前に読むので管理用のキーを使う】
 *   ログイン前は RLS の下で何も読めない。読むのは会社の名前だけで、ほかの列・ほかの表には触れない。
 *   会社名をログイン画面に出すこと自体は、利用者が承認したセキュリティの判断（ADR 0023 追記）。
 *
 * 失敗しても画面は出す（名前を出さないだけ）。
 */

import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'

export async function loginOrganizationName(): Promise<string | null> {
  try {
    const { data, error } = await createAdminClient()
      .from('organizations')
      .select('name')
      .eq('is_active', true)
      .limit(2)
    if (error !== null || data === null || data.length !== 1) return null
    const name = data[0]!.name.trim()
    return name === '' ? null : name
  } catch {
    return null
  }
}
