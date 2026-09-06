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

/** ログインしていなくてもアクセスできるパス。 */
const PUBLIC_PATHS = ['/login', '/no-access', '/auth/callback', '/auth/error']

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request })

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) return response

  const supabase = createServerClient<Database>(url, anonKey, {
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
