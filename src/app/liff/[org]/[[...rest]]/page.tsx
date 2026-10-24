import { redirect } from 'next/navigation'

import { resolveAuth } from '@/modules/auth/context'
import { getLiffEntry } from '@/modules/line/login'
import { liffStateTarget, liffTargetPath, lineLoginRefusalMessage } from '@/modules/line/domain/login'
import { resolveLineLoginConfig } from '@/modules/line/login-provider'

import { LiffLogin } from './liff-login'

export const metadata = { title: 'LINE で開く | Company OS' }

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
  if (auth.ok && auth.context.organizationId === org) redirect(target)

  const entry = resolveLineLoginConfig() === null ? null : await getLiffEntry(org)

  if (entry === null || !entry.enabled) {
    return (
      <main className="centered">
        <div className="card">
          <h1>LINE で開く</h1>
          <p className="notice error" role="alert">
            {lineLoginRefusalMessage(entry === null ? 'not_configured' : 'disabled')}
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
