import { resolveLineLoginConfig } from '@/modules/line/login-provider'

import { LoginForm } from './login-form'

export const metadata = { title: 'ログイン | Company OS' }

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams

  // LINE ログインのチャネルが設定されているときだけボタンを出す（ADR 0014）。
  // 会社ごとの有効・無効はログイン前には分からないため、押した後に判定する。
  const lineAvailable = resolveLineLoginConfig() !== null
  const lineHref = `/auth/line?next=${encodeURIComponent(next ?? '/')}`

  return (
    <main className="centered">
      <div className="card">
        <h1>Company OS</h1>
        <p className="muted">Google アカウントか、登録されたメールアドレスでログインしてください。</p>

        <LoginForm next={next ?? '/'} />

        {lineAvailable && (
          <>
            <p className="muted" style={{ margin: '16px 0 8px' }}>
              LINE を連携済みの方は、LINE でもログインできます。
            </p>
            <a href={lineHref} className="button secondary">
              LINE でログイン
            </a>
          </>
        )}

        <p className="muted" style={{ marginTop: 24 }}>
          ログインできるのは、管理者があらかじめ登録したメンバーのみです。
          登録されていない場合は管理者にご依頼ください。
        </p>

        <p className="muted" style={{ marginTop: 16 }}>
          <a href="/about">Company OS について</a> ・ <a href="/privacy">プライバシーポリシー</a>
        </p>
      </div>
    </main>
  )
}
