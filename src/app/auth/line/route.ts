/**
 * ログイン画面の「LINE でログイン」を押したときの入口。ADR 0014。
 *
 * LINE の認可画面へ送り出す。帰りは /auth/line/callback に来る。
 * 行きと帰りをつなぐ値（state・nonce・PKCE）は Cookie に入れる（login-flow.ts）。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { lineLoginRefusalMessage } from '@/modules/line/domain/login'
import {
  createLineLoginFlow,
  LINE_CALLBACK_PATH,
  LINE_FLOW_COOKIE,
  LINE_FLOW_COOKIE_PATH,
  LINE_FLOW_MAX_AGE_SECONDS,
  serialiseFlow,
} from '@/modules/line/login-flow'
import { buildAuthorizeUrl, resolveLineLoginConfig } from '@/modules/line/login-provider'

export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl

  const config = resolveLineLoginConfig()
  if (config === null) {
    const url = new URL('/auth/error', origin)
    url.searchParams.set('reason', lineLoginRefusalMessage('not_configured'))
    return NextResponse.redirect(url)
  }

  const flow = createLineLoginFlow(searchParams.get('next'))
  const authorizeUrl = buildAuthorizeUrl(config, {
    // LINE Developers に登録したコールバック URL と一字一句同じである必要がある
    redirectUri: new URL(LINE_CALLBACK_PATH, origin).toString(),
    state: flow.state,
    nonce: flow.nonce,
    codeChallenge: flow.codeChallenge,
  })

  const response = NextResponse.redirect(authorizeUrl)
  response.cookies.set(LINE_FLOW_COOKIE, serialiseFlow(flow), {
    httpOnly: true,
    secure: request.nextUrl.protocol === 'https:',
    // LINE から戻ってくる遷移（別サイトからの GET）でも送られるよう lax にする
    sameSite: 'lax',
    path: LINE_FLOW_COOKIE_PATH,
    maxAge: LINE_FLOW_MAX_AGE_SECONDS,
  })
  return response
}
