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

import { lineLoginRefusalMessage } from '@/modules/line/domain/login'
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
    return fail(
      error === 'access_denied'
        ? 'LINE でのログインを取り消しました。もう一度お試しいただくか、Google かメールアドレスでログインしてください。'
        : `LINE でのログインに失敗しました（${searchParams.get('error_description') ?? error}）`,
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

  const outcome = await signInWithLineIdToken(exchanged.value, flow.nonce, 'web')
  if (!outcome.ok) {
    return fail(
      outcome.reason === 'session_failed'
        ? 'ログインの処理に失敗しました。しばらくしてからもう一度お試しください。'
        : lineLoginRefusalMessage(outcome.reason),
    )
  }

  const response = NextResponse.redirect(new URL(flow.next, origin))
  response.cookies.set(LINE_FLOW_COOKIE, '', { path: LINE_FLOW_COOKIE_PATH, maxAge: 0 })
  return response
}
