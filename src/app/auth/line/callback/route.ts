/**
 * LINE の認可画面から戻ってくるところ。ADR 0014。
 *
 * 1. Cookie の state と、戻ってきた state が一致するか（自分が送り出したログインか）
 * 2. 認可コードを ID トークンに換える（PKCE の verifier を添える）
 * 3. ID トークンを LINE に確かめさせ、連携済みのメンバーとしてログインさせる
 *
 * ここではメンバー登録の最終確認はしない。Google のときと同じく、
 * 業務画面のレイアウト（requireMember）が確認する。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { resolveAuth } from '@/modules/auth/context'
import { lineLoginRefusalMessage } from '@/modules/line/domain/login'
import { linkLineByIdToken } from '@/modules/line/link-direct'
import { signInWithLineIdToken } from '@/modules/line/login'
import {
  LINE_CALLBACK_PATH,
  LINE_FLOW_COOKIE,
  LINE_FLOW_COOKIE_PATH,
  parseFlow,
  sameState,
} from '@/modules/line/login-flow'
import { exchangeCode, resolveLineLoginConfig } from '@/modules/line/login-provider'

export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl

  const fail = (message: string) => {
    const url = new URL('/auth/error', origin)
    url.searchParams.set('reason', message)
    const response = NextResponse.redirect(url)
    response.cookies.set(LINE_FLOW_COOKIE, '', { path: LINE_FLOW_COOKIE_PATH, maxAge: 0 })
    return response
  }

  const error = searchParams.get('error')
  if (error !== null) {
    // 同意画面で「キャンセル」を押した場合など
    // LINE が返した説明文は画面に出さない（誰でもこの URL に好きな文を付けて、アプリの画面に表示させられるため）
    if (error !== 'access_denied') console.warn('[line-login] 認可でエラー', error, searchParams.get('error_description'))
    return fail(
      error === 'access_denied'
        ? 'LINE でのログインを取り消しました。もう一度お試しいただくか、メールアドレスでログインしてください。'
        : 'LINE でのログインに失敗しました。もう一度お試しいただくか、メールアドレスでログインしてください。',
    )
  }

  const flow = parseFlow(request.cookies.get(LINE_FLOW_COOKIE)?.value)
  if (flow === null || !sameState(flow.state, searchParams.get('state'))) {
    // Cookie が無い = 10 分以上たった、別のブラウザで開いた、など
    return fail('ログインの有効時間が切れました。もう一度「LINE でログイン」を押してください。')
  }

  const code = searchParams.get('code')
  const config = resolveLineLoginConfig()
  if (code === null || config === null) return fail(lineLoginRefusalMessage('not_configured'))

  const exchanged = await exchangeCode(config, {
    code,
    redirectUri: new URL(LINE_CALLBACK_PATH, origin).toString(),
    codeVerifier: flow.verifier,
  })
  if (!exchanged.ok) {
    console.warn('[line-login] 認可コードの交換に失敗しました', exchanged.error)
    return fail(lineLoginRefusalMessage('invalid_token'))
  }

  const done = (path: string) => {
    const response = NextResponse.redirect(new URL(path, origin))
    response.cookies.set(LINE_FLOW_COOKIE, '', { path: LINE_FLOW_COOKIE_PATH, maxAge: 0 })
    return response
  }

  // ── つなぐ（ログインしている本人の LINE として）（2026-11-01）──
  if (flow.mode === 'link') {
    const auth = await resolveAuth()
    // ログインが切れていたら、ログインしてからもう一度つなぐ
    if (!auth.ok) return done(`/login?next=${encodeURIComponent(`/auth/line?mode=link&next=${encodeURIComponent(flow.next)}`)}`)
    const linked = await linkLineByIdToken(auth.context, exchanged.value, flow.nonce, 'web')
    if (!linked.ok) {
      return fail(
        linked.reason === 'not_friend'
          ? 'LINE とつなげませんでした。会社の公式アカウントを友だち追加してから、もう一度「LINE で連携する」を押してください。'
          : linked.reason === 'used_by_other'
            ? 'この LINE は別のメンバーにつながっています。自分の LINE でつなぐときは、設定の「LINE 連携」のコードでつないでください。'
            : 'LINE とつなげませんでした。もう一度お試しいただくか、設定の「LINE 連携」のコードでつないでください。',
      )
    }
    return done(withQuery(flow.next, 'line', 'linked'))
  }

  const outcome = await signInWithLineIdToken(exchanged.value, flow.nonce, 'web')
  if (!outcome.ok) {
    // まだつないでいない LINE なら、メールアドレスでログインした後に、続けてこの LINE をつなぐ。
    // 以前は「先にブラウザでログインして、設定から連携してください」で止まっていた（2026-11-01）
    if (outcome.reason === 'not_linked') {
      const linkThenGo = `/auth/line?mode=link&next=${encodeURIComponent(flow.next)}`
      return done(`/login?line=unlinked&next=${encodeURIComponent(linkThenGo)}`)
    }
    return fail(
      outcome.reason === 'session_failed'
        ? 'ログインの処理に失敗しました。しばらくしてからもう一度お試しください。'
        : lineLoginRefusalMessage(outcome.reason),
    )
  }

  return done(flow.next)
}

/** 同じサイトの中のパスに問い合わせを 1 つ足す */
function withQuery(path: string, key: string, value: string): string {
  const url = new URL(path, 'https://example.invalid')
  url.searchParams.set(key, value)
  return `${url.pathname}${url.search}`
}
