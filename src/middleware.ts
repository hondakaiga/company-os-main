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
const PUBLIC_PATHS = [
  '/login',
  // アプリの紹介とプライバシーポリシー。Google のログイン設定（外部・本番環境）に URL を登録するため、
  // ログインしていない人や Google からも開けるようにする。業務データは何も出さない。
  '/about',
  '/privacy',
  '/no-access',
  '/auth/callback',
  '/auth/error',
  '/api/cron',
  '/api/webhooks',
  // LINE でのログイン（ADR 0014）。ログインする前に通る入口なので遮断しない。
  // それぞれ LINE が発行した ID トークンを LINE に確かめさせてから、はじめてログインさせる。
  '/auth/line',
  '/api/auth/line',
  '/liff',
]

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

  // トークンを検証し、必要なら更新する。この呼び出しを削除するとセッションが切れやすくなる。
  //
  // getUser() ではなく getClaims() を使うのは、署名鍵が非対称なら手元で検証が
  // 完結し、毎リクエストの往復が 1 回減るため。対称鍵のままなら getUser() と
  // 同じ動きになるので、遅くなることはない。
  // なお、ここでの判定は「ログイン画面へ送るか」だけに使う。
  // メンバーかどうかの確認は app/(app)/layout.tsx が改めて行う。
  const { data: claimsData } = await supabase.auth.getClaims()
  const user = claimsData?.claims?.sub ? { id: claimsData.claims.sub } : null

  const { pathname } = request.nextUrl

  if (!user && !isPublicPath(pathname)) {
    const loginUrl = request.nextUrl.clone()
    loginUrl.pathname = '/login'
    loginUrl.search = ''
    // ログイン後に元のページへ戻す。問い合わせ（?date=… など）も持ち越す（2026-11-01）。
    // LINE の通知のリンク（/performance/new?date=…）から開いたとき、ログイン後にその日の画面が開くように
    const back = `${pathname}${request.nextUrl.search}`
    if (back !== '/') loginUrl.searchParams.set('next', back)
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
