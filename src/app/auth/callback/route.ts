/**
 * Google OAuth のコールバック。
 *
 * Supabase Auth が発行した認可コードをセッションへ交換する。
 * ここではメンバー登録の確認をしない（業務画面のレイアウトが行う）。
 */

import { NextResponse, type NextRequest } from 'next/server'

import { createClient } from '@/lib/supabase/server'

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl

  const code = searchParams.get('code')
  const next = searchParams.get('next') ?? '/'
  const error = searchParams.get('error')
  const errorDescription = searchParams.get('error_description')

  // オープンリダイレクトを防ぐため、同一オリジン内のパスのみ許可する
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/'

  if (error) {
    const url = new URL('/auth/error', origin)
    url.searchParams.set('reason', errorDescription ?? error)
    return NextResponse.redirect(url)
  }

  if (!code) {
    const url = new URL('/auth/error', origin)
    url.searchParams.set('reason', '認可コードが返されませんでした')
    return NextResponse.redirect(url)
  }

  const supabase = await createClient()
  const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code)

  if (exchangeError) {
    const url = new URL('/auth/error', origin)
    url.searchParams.set('reason', exchangeError.message)
    return NextResponse.redirect(url)
  }

  return NextResponse.redirect(new URL(safeNext, origin))
}
