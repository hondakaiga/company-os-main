/**
 * ログインしている本人の LINE を、LINE ログインで確かめた ID で直接つなぐ（2026-11-01）。
 *
 * 【これまでの手順と、なぜ減らせるか】
 *   これまでは「友だち追加 → アプリで 6 桁のコードを出す → LINE に切り替えてトークに送る」
 *   の 3 手順で、アプリと LINE を行き来する必要があった。
 *   コードを送らせていたのは「この LINE を持っている人」と「アプリにログインしている人」が
 *   同じ人だと確かめるため。LINE ログイン（LIFF・ログイン画面の LINE ボタン）を使えば、
 *   LINE が本人の LINE ユーザー ID を署名付きで渡してくるので、同じことがその場で確かめられる。
 *     - アプリ側の本人 … いまのログイン（メールのコードで本人確認済み）
 *     - LINE 側の本人  … LINE が検証した ID トークン（login-provider.ts の verifyIdToken）
 *   この 2 つが同じブラウザで揃ったときだけつなぐ。
 *
 * 【LINE ユーザー ID は通知のものと同じか、つなぐ前に確かめる】
 *   LINE ログインのチャネルと、通知（Messaging API）のチャネルは同じプロバイダーに作る
 *   （構築手順書 12 章）。同じプロバイダーなら、同じ人の LINE ユーザー ID は一致する。
 *   ただし誤って別のプロバイダーに作っていると ID が違い、つないでも通知が届かない（しかも
 *   それまで正しくつながっていた ID を上書きしてしまう）。そこで、つなぐ前に通知の公式アカウントから
 *   その ID が友だちとして見えるかを確かめ（provider.ts の checkFriend）、見えなければつながない。
 *   LINE の中（リッチメニュー）から開いた人や、同意の画面で友だち追加した人は、この時点で友だちになっている。
 *
 * 【DB の関数はこれまでと同じものを使う】
 *   コードを出す（本人の権限で）→ そのコードで紐付ける（Webhook と同じ関数）を続けて行う。
 *   新しい DB 関数を作らずに済み、「他人の分は出せない」などの判定もこれまでと同じになる。
 *   コードは画面にも LINE にも出ず、その場で使い切る。
 *   コードを出すと一時的に「コード発行済み」になるため、
 *     - すでに同じ LINE でつながっていれば、何もしない
 *     - 紐付けに失敗したら、前につながっていた LINE に戻す（通知が止まったままにしない）
 *
 * 【別の人の LINE を黙って付け替えない】
 *   コードでの連携では、LINE の持ち主が自分でコードを送るので、前の持ち主から外すのは正しい（機種の譲渡など）。
 *   ここは LINE の中で開いただけでも動くため、その LINE がすでに別のメンバーにつながっていたら断り、
 *   コードでの連携に回す（共有の端末で、別の人のログインが残っていた場合などに取り違えないため）。
 *
 * 【記録】つないだことは監査ログに残す（LINE でのログインの入口を作る操作のため）。
 */

import 'server-only'

import { recordAudit } from '@/modules/audit/record'
import type { AuthContext } from '@/modules/auth/context'

import { checkIdTokenClaims } from './domain/login'
import { resolveLineLoginConfig, verifyIdToken } from './login-provider'
import { checkFriend, resolveLineConfig } from './provider'
import { issueLinkCode } from './repository'
import { findLinkedMembersByLineUser, getLineTarget, linkLineAccountByCode } from './system-repository'

/** LINE の中で開いたときに、つなぐのを試さない印（つなげなかった後の 1 日）。/api/line/link が書き、/liff が読む */
export const LINE_LINK_SKIP_COOKIE = 'line_link_skip'

export type DirectLinkOutcome =
  | { ok: true; displayName: string | null }
  /**
   * not_friend    … 公式アカウントの友だちになっていない（または ID が通知のチャネルと合わない）
   * used_by_other … その LINE は別のメンバーにつながっている
   */
  | { ok: false; reason: 'not_configured' | 'invalid_token' | 'not_friend' | 'used_by_other' | 'not_linked' }

/**
 * ID トークンを確かめ、ログインしている本人の LINE としてつなぐ。
 *
 * @param nonce 認可コードの流れでは送り出したときの nonce。LIFF では null
 */
export async function linkLineByIdToken(
  context: AuthContext,
  idToken: string,
  nonce: string | null,
  via: 'web' | 'liff',
): Promise<DirectLinkOutcome> {
  const config = resolveLineLoginConfig()
  const messaging = resolveLineConfig()
  if (config === null || messaging === null) return { ok: false, reason: 'not_configured' }

  const verified = await verifyIdToken(config, { idToken, nonce })
  if (!verified.ok) {
    console.warn('[line-link] ID トークンの検証に失敗しました', verified.error)
    return { ok: false, reason: 'invalid_token' }
  }
  const checked = checkIdTokenClaims(verified.value, {
    channelId: config.channelId,
    nonce,
    nowSeconds: Math.floor(Date.now() / 1000),
  })
  if (!checked.ok) {
    console.warn('[line-link] ID トークンの中身が想定と違います', checked.problem)
    return { ok: false, reason: 'invalid_token' }
  }

  // 通知の宛先として使える ID か（友だちで、同じプロバイダーの ID か）
  const friend = await checkFriend(messaging, checked.lineUserId)
  if (friend !== 'found') {
    console.warn('[line-link] 公式アカウントから見えない LINE のため、つなぎませんでした', friend)
    return { ok: false, reason: friend === 'not_found' ? 'not_friend' : 'not_linked' }
  }

  const displayName = verified.value.name ?? null

  // すでにこの LINE でつながっていれば、何もしない
  const previous = await getLineTarget(context.organizationId, context.memberId)
  if (previous !== null && previous.status === 'linked' && previous.lineUserId === checked.lineUserId) {
    return { ok: true, displayName }
  }

  // 別のメンバーにつながっている LINE は付け替えない（コードでの連携に回す）
  const holders = await findLinkedMembersByLineUser(context.organizationId, checked.lineUserId)
  if (holders.some((memberId) => memberId !== context.memberId)) {
    console.warn('[line-link] 別のメンバーにつながっている LINE のため、つなぎませんでした')
    return { ok: false, reason: 'used_by_other' }
  }

  // 本人の権限でコードを出す（ログインしていない・この会社のメンバーでなければ出せない）
  const issued = await issueLinkCode(context.organizationId)
  if (!issued.ok || issued.code === undefined) {
    console.warn('[line-link] コードを出せませんでした', issued.reason)
    return { ok: false, reason: 'not_linked' }
  }
  const code = issued.code

  let linked: Awaited<ReturnType<typeof linkLineAccountByCode>>
  try {
    linked = await linkLineAccountByCode(code, checked.lineUserId, displayName)
  } catch (cause) {
    console.error('[line-link] 紐付けで例外が発生しました', cause)
    linked = { ok: false, reason: 'exception' }
  }
  if (!linked.ok) {
    console.warn('[line-link] 紐付けに失敗しました', linked.reason)
    // 前につながっていた LINE に戻す（コードを出した時点で「コード発行済み」になり、通知が止まっているため）。
    // 戻せたかどうかに関わらず、出したコードはこれで使い切る
    const before = previous?.lineUserId ?? null
    if (before !== null && (previous?.status === 'linked' || previous?.status === 'blocked')) {
      await linkLineAccountByCode(code, before, null).catch((cause: unknown) =>
        console.error('[line-link] 前の連携に戻せませんでした', cause),
      )
    }
    return { ok: false, reason: 'not_linked' }
  }

  await recordAudit(context, {
    action: 'line.linked',
    targetType: 'organization_member',
    targetId: context.memberId,
    after: { via, method: 'line_login' },
  })
  return { ok: true, displayName }
}
