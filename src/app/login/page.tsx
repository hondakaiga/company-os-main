import { resolveLineLoginConfig } from '@/modules/line/login-provider'

import { loginOrganizationName } from '@/modules/organizations/login-name'
import { PRODUCT_LOGO_ON_DARK_SRC, PRODUCT_LOGO_RATIO, PRODUCT_NAME } from '@/modules/shared/product'

import { LoginForm } from './login-form'

export const metadata = { title: 'ログイン' }

export default async function LoginPage({
  searchParams,
}: {
  /** line=unlinked … 「LINE でログイン」を押したが、その LINE がまだつながっていなかった */
  searchParams: Promise<{ next?: string; line?: string }>
}) {
  const { next, line } = await searchParams

  // LINE ログインのチャネルが設定されているときだけボタンを出す（ADR 0014）。
  // 会社ごとの有効・無効はログイン前には分からないため、押した後に判定する。
  const lineAvailable = resolveLineLoginConfig() !== null
  const lineHref = `/auth/line?next=${encodeURIComponent(next ?? '/')}`
  // 利用中の会社が 1 社だけの環境なら、その会社名を出す（どの会社のログイン画面か分かるように）
  const organizationName = await loginOrganizationName()

  return (
    <main className="auth">
      {/* 左（スマホでは上）: サービスのロゴだけ。紺の地にロゴの色の光を差す（一文は置かない。2026-10-26 利用者の指示） */}
      <aside className="auth-brand">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="auth-logo"
          src={PRODUCT_LOGO_ON_DARK_SRC}
          alt={PRODUCT_NAME}
          width={Math.round(40 * PRODUCT_LOGO_RATIO)}
          height={40}
        />
      </aside>

      <section className="auth-main">
        <div className="auth-card">
          {organizationName !== null && <p className="auth-org">{organizationName}</p>}
          <h1>ログイン</h1>
          <p className="muted">会社に登録されたメールアドレスでログインしてください。</p>

          {line === 'unlinked' && (
            <p className="notice" role="status">
              この LINE はまだアプリとつながっていません。会社に登録したメールアドレスで 1 回だけログインしてください。
              続けてこの LINE とつながり、次からは LINE だけでログインできます。
            </p>
          )}

          <LoginForm next={next ?? '/'} />

          {lineAvailable && line !== 'unlinked' && (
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
