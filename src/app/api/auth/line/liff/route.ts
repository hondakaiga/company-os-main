/**
 * LINE の中（LIFF）で開いたときのログイン。ADR 0014。
 *
 * LIFF の画面が LINE から受け取った ID トークンを送ってくる。
 * それを LINE に確かめさせ、連携済みのメンバーとしてログインさせる。
 *
 * 【プロフィールは受け取らない】
 *   LINE の指針どおり、画面側が読んだユーザー ID や名前は信用しない。
 *   受け取るのは ID トークンだけで、中身は LINE の検証 API に確かめさせる。
 *
 * 【よそのサイトから呼ばせない】
 *   よそのサイトが、攻撃者自身の ID トークンをこの URL に送らせると、
 *   被害者のブラウザが攻撃者としてログインした状態になる（ログイン CSRF）。
 *   JSON でしか受け付けず、Origin が自分自身であることを確かめる。
 */

import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { lineLoginRefusalMessage } from '@/modules/line/domain/login'
import { signInWithLineIdToken } from '@/modules/line/login'

const bodySchema = z.object({ idToken: z.string().min(1).max(4096) })

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin')
  if (origin === null || origin !== request.nextUrl.origin) {
    return NextResponse.json({ ok: false, message: '不正な呼び出しです。' }, { status: 403 })
  }
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) {
    return NextResponse.json({ ok: false, message: '不正な呼び出しです。' }, { status: 415 })
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, message: lineLoginRefusalMessage('invalid_token') }, { status: 400 })
  }

  const outcome = await signInWithLineIdToken(parsed.data.idToken, null, 'liff')
  if (!outcome.ok) {
    const message =
      outcome.reason === 'session_failed'
        ? 'ログインの処理に失敗しました。しばらくしてからもう一度お試しください。'
        : lineLoginRefusalMessage(outcome.reason)
    return NextResponse.json({ ok: false, reason: outcome.reason, message }, { status: 200 })
  }

  return NextResponse.json({ ok: true })
}
