import { resolveLineLoginConfig } from '@/modules/line/login-provider'

import { PRODUCT_LOGO_ON_DARK_SRC, PRODUCT_LOGO_RATIO, PRODUCT_NAME } from '@/modules/shared/product'

import { LoginForm } from './login-form'

export const metadata = { title: 'ログイン' }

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
    <main className="auth">
      {/* 左（スマホでは上）: サービスのロゴ。紺の地にロゴの色の光を差す */}
      <aside className="auth-brand">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="auth-logo"
          src={PRODUCT_LOGO_ON_DARK_SRC}
          alt={PRODUCT_NAME}
          width={Math.round(40 * PRODUCT_LOGO_RATIO)}
          height={40}
        />
        <p className="auth-lead">経費・請求書・給与明細・実績を、ひとつに。</p>
      </aside>

      <section className="auth-main">
        <div className="auth-card">
          <h1>ログイン</h1>
          <p className="muted">会社に登録されたメールアドレスでログインしてください。</p>

          <LoginForm next={next ?? '/'} />

          {lineAvailable && (
            <>
              <p className="muted login-divider">LINE を連携済みの方は</p>
              <a href={lineHref} className="button secondary">
                LINE でログイン
              </a>
            </>
          )}

          <p className="muted auth-note">
            ログインできるのは、管理者があらかじめ登録したメンバーのみです。
            登録されていない場合は管理者にご依頼ください。
          </p>
        </div>

        <p className="muted auth-links">
          <a href="/about">{PRODUCT_NAME} について</a> ・ <a href="/privacy">プライバシーポリシー</a>
        </p>
      </section>
    </main>
  )
}
