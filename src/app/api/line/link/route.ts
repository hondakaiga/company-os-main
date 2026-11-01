/**
 * LINE の中（LIFF）で、ログインしている本人の LINE をつなぐ（2026-11-01）。
 *
 * LIFF の画面が LINE から受け取った ID トークンを送ってくる。
 * それを LINE に確かめさせ、いまログインしている人の LINE としてつなぐ（link-direct.ts）。
 * これで、連携コードを出して LINE のトークへ送る手順が要らなくなる。
 *
 * 【よそのサイトから呼ばせない】
 *   よそのサイトが攻撃者自身の ID トークンをここへ送らせると、被害者のアカウントに
 *   攻撃者の LINE がつながり、通知や LINE でのログインを奪われる。
 *   /api/auth/line/liff と同じく、JSON でしか受け付けず、Origin が自分自身であることを確かめる。
 */

import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { resolveAuth } from '@/modules/auth/context'
import { LINE_LINK_SKIP_COOKIE, linkLineByIdToken } from '@/modules/line/link-direct'

const bodySchema = z.object({ idToken: z.string().min(1).max(4096) })

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin')
  if (origin === null || origin !== request.nextUrl.origin) {
    return NextResponse.json({ ok: false, message: '不正な呼び出しです。' }, { status: 403 })
  }
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) {
    return NextResponse.json({ ok: false, message: '不正な呼び出しです。' }, { status: 415 })
  }

  const auth = await resolveAuth()
  if (!auth.ok) return NextResponse.json({ ok: false, message: 'ログインが必要です。' }, { status: 401 })

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ ok: false, message: '不正な呼び出しです。' }, { status: 400 })

  const outcome = await linkLineByIdToken(auth.context, parsed.data.idToken, null, 'liff')
  if (!outcome.ok) {
    const response = NextResponse.json({
      ok: false,
      message:
        outcome.reason === 'used_by_other'
          ? 'この LINE は別のメンバーにつながっています。自分の LINE でつなぐときは、設定の「LINE 連携」のコードでつないでください。'
          : 'LINE とつなげませんでした。設定の「LINE 連携」からもう一度お試しください。',
    })
    // つなげなかった人に、LINE から開くたびに同じ確かめをさせない（1 日だけ、つなぐのを試さずに開く）
    response.cookies.set(LINE_LINK_SKIP_COOKIE, '1', {
      httpOnly: true,
      secure: request.nextUrl.protocol === 'https:',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24,
    })
    return response
  }
  const response = NextResponse.json({ ok: true })
  response.cookies.set(LINE_LINK_SKIP_COOKIE, '', { path: '/', maxAge: 0 })
  return response
}
