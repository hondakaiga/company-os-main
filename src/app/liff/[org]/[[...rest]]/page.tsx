import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

import { resolveAuth } from '@/modules/auth/context'
import { getLiffEntry } from '@/modules/line/login'
import { LINE_LINK_SKIP_COOKIE } from '@/modules/line/link-direct'
import { getMyLineAccount } from '@/modules/line/repository'
import { resolveLineConfig } from '@/modules/line/provider'
import { liffStateTarget, liffTargetPath, lineLoginRefusalMessage } from '@/modules/line/domain/login'
import { resolveLineLoginConfig } from '@/modules/line/login-provider'

import { LiffLogin } from './liff-login'

export const metadata = { title: 'LINE で開く' }

/**
 * LINE の中（LIFF）で開いたときの入口。ADR 0014。
 *
 * リッチメニューの `https://liff.line.me/<LIFF ID>/expenses/new` を押すと、
 * LINE がこの画面を `/liff/<組織>/expenses/new` として開く。
 * ここで LINE の ID トークンを使ってログインし、後ろのパス（expenses/new）へ移る。
 *
 * 組織が URL に入っているのは、ログイン前に「どの LIFF ID で初期化するか」を
 * 決める必要があるため（LIFF ID は会社ごとに違う）。組織 ID は秘密ではない。
 *
 * 【ログイン済みなら、すぐ行き先へ】（2026-10-24 利用者の指示「ログインが多すぎるので工程を省きたい」）
 *   以前は開くたびに LIFF の読み込み → LINE の確認 → ログイン → 移動を毎回行い、
 *   「LINE で確認しています…」「ログインしています…」が毎回出ていた。
 *   この会社のメンバーとしてログイン済み（LINE の中のブラウザに前回のログインが残っている）なら、
 *   ここで何もせず行き先へ移る。LINE が最初に開く `?liff.state=…` の段階でも行き先を読んで移るので、
 *   画面の読み込みも 1 回で済む。ログインが切れているときだけ、従来どおり LINE で確認する。
 *
 * 【まだつないでいない LINE は、ここでつなぐ】（2026-11-01）
 *   ログイン済みでも、この人の LINE がつながっていない（一度もつないでいない・ブロックして外れた）なら、
 *   LINE の ID を確かめてつないでから行き先へ移る。通知が届かないまま気づかれない状態を残さないため。
 *   つながっている人は、これまでどおり何もせずに移る。
 */
export default async function LiffEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; rest?: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { org, rest } = await params
  const raw = await searchParams
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') query.set(key, value)
  }
  const state = typeof raw['liff.state'] === 'string' ? raw['liff.state'] : null
  const target = state !== null ? liffStateTarget(state) : liffTargetPath(rest, query.toString())

  const auth = await resolveAuth()
  const lineLoginReady = resolveLineLoginConfig() !== null
  if (auth.ok && auth.context.organizationId === org) {
    // つなぐのは、通知の設定もあり、前につなげなかった印（1 日）が無いときだけ。毎回の読み込みを重くしない
    const canLink =
      lineLoginReady && resolveLineConfig() !== null && (await cookies()).get(LINE_LINK_SKIP_COOKIE) === undefined
    const mine = canLink ? await getMyLineAccount(org, auth.context.memberId) : null
    if (!canLink || mine?.status === 'linked') redirect(target)
    const linkEntry = await getLiffEntry(org)
    if (linkEntry === null) redirect(target)
    return (
      <main className="centered">
        <div className="card">
          <h1>LINE で開く</h1>
          <LiffLogin liffId={linkEntry.liffId} target={target} mode="link-only" />
        </div>
      </main>
    )
  }

  const entry = lineLoginReady ? await getLiffEntry(org) : null

  // LINE でのログインを使わない会社でも、LINE の中でメールアドレスでログインできるようにする
  if (entry !== null && !entry.enabled) {
    return (
      <main className="centered">
        <div className="card">
          <h1>ログイン</h1>
          <LiffLogin liffId={entry.liffId} target={target} mode="email" />
        </div>
      </main>
    )
  }

  if (entry === null) {
    return (
      <main className="centered">
        <div className="card">
          <h1>LINE で開く</h1>
          <p className="notice error" role="alert">
            {lineLoginRefusalMessage('not_configured')}
          </p>
          <p>
            <a href="/login">ログイン画面へ</a>
          </p>
        </div>
      </main>
    )
  }

  return (
    <main className="centered">
      <div className="card">
        <h1>LINE で開く</h1>
        <LiffLogin liffId={entry.liffId} target={target} />
      </div>
    </main>
  )
}
