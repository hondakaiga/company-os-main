/**
 * セッションの更新と、未認証ユーザーの遮断。
 *
 * 【ここでやること / やらないこと】
 *   やる  : Supabase セッションの更新（Cookie の書き換え）と、未ログインの遮断
 *   やらない: メンバー登録の確認
 *
 *   メンバー確認は DB アクセスが必要で、middleware は全リクエストで走るため
 *   ここには置かない。業務画面のレイアウト（app/(app)/layout.tsx）で
 *   requireMember() が確認し、未登録なら /no-access へ送る。
 *
 *   仮にこの middleware をすり抜けても、RLS により全テーブルが 0 行になるため
 *   データは見えない。
 */

import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

import type { Database } from '@/lib/supabase/database.types'
import { publishableKeyOrNull, supabaseUrlOrNull } from '@/lib/supabase/env'

/**
 * ログインしていなくてもアクセスできるパス。
 *
 * /api/cron と /api/webhooks は人ではなく Cron・外部サービスが呼ぶ。
 * ログインの Cookie を持たないため、ここで遮断すると /login へ転送されて
 * 一度も実行されない（月次集計メールが届かなかった原因）。
 * これらは各 Route Handler が CRON_SECRET・署名で自分自身を守っている。
 */
const PUBLIC_PATHS = ['/login', '/no-access', '/auth/callback', '/auth/error', '/api/cron', '/api/webhooks']

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request })

  // 環境変数が未設定のときは素通しする。
  // ここで例外を投げると、設定ミスで全ページが 500 になる。
  const url = supabaseUrlOrNull()
  const key = publishableKeyOrNull()
  if (url === null || key === null) return response

  const supabase = createServerClient<Database>(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value)
        }
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  // getUser() を呼ぶことでトークンが検証され、必要なら更新される。
  // この呼び出しを削除するとセッションが切れやすくなる。
  const {
    data: { user },
  } = await supabase.auth.getUser()

  const { pathname } = request.nextUrl

  if (!user && !isPublicPath(pathname)) {
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = '/login'
    loginUrl.search = ''
    // ログイン後に元のページへ戻す
    if (pathname !== '/') loginUrl.searchParams.set('next', pathname)
    return NextResponse.redirect(loginUrl)
  }

  if (user && pathname === '/login') {
    const homeUrl = request.nextUrl.clone()
    homeUrl.pathname = '/'
    homeUrl.search = ''
    return NextResponse.redirect(homeUrl)
  }

  return response
}

export const config = {
  matcher: [
    /*
     * 静的ファイルと画像最適化のリクエストは除外する。
     * これらで毎回 getUser() を呼ぶと無駄に遅くなる。
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
}
