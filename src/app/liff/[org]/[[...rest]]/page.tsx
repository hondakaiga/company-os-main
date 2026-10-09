import { getLiffEntry } from '@/modules/line/login'
import { liffTargetPath, lineLoginRefusalMessage } from '@/modules/line/domain/login'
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
 */
export default async function LiffEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; rest?: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { org, rest } = await params
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === 'string') query.set(key, value)
  }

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
        <LiffLogin liffId={entry.liffId} target={liffTargetPath(rest, query.toString())} />
      </div>
    </main>
  )
}
