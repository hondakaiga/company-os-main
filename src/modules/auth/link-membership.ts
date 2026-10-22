/**
 * ログインした人を、そのアドレスで招待されているメンバーに紐付ける。
 *
 * 【なぜ必要か】
 *   通常は、Supabase のユーザーが作られた瞬間に DB のトリガ（002 の handle_new_user）が
 *   invited_email の一致するメンバーへ user_id を入れる。
 *   しかし「招待される前に一度ログインを試した人」は、ユーザーが先にできているため
 *   トリガが動かず、招待した後もずっと「利用登録されていません」になってしまう。
 *   ログインに成功した時点で、同じことをもう一度行う。
 *
 * 【安全か】
 *   呼ぶのは本人確認（Google・メールのコード）に成功した直後だけで、
 *   アドレスはその本人確認で確かめられたもの。トリガと同じく、
 *   まだ誰にも紐付いていない・削除されていないメンバーだけを対象にする。
 *   すでに別の人が紐付いているメンバーは書き換えない。
 */

import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'

export async function linkInvitedMemberships(userId: string, email: string): Promise<void> {
  const normalised = email.trim().toLowerCase()
  if (normalised === '') return

  try {
    const supabase = createAdminClient()

    const pattern = normalised.replace(/[\\%_]/g, (char) => `\\${char}`)
    const { data: rows, error } = await supabase
      .from('organization_members')
      .select('id, organization_id, invited_email')
      .is('user_id', null)
      .is('deleted_at', null)
      .ilike('invited_email', pattern)
    if (error) throw new Error(error.message)

    const targets = (rows ?? []).filter((row) => row.invited_email.trim().toLowerCase() === normalised)

    for (const row of targets) {
      const { error: updateError } = await supabase
        .from('organization_members')
        .update({ user_id: userId })
        .eq('id', row.id)
        .eq('organization_id', row.organization_id)
        .is('user_id', null)
      if (updateError) throw new Error(updateError.message)
    }
  } catch (cause) {
    // 紐付けに失敗しても、ログイン自体は止めない（業務画面で「利用登録されていません」と出る）
    console.error('[auth] 招待済みメンバーへの紐付けに失敗しました', cause)
  }
}
