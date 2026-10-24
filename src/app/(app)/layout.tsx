import { redirect } from 'next/navigation'

import { SignOutButton } from '@/app/no-access/sign-out-button'
import { MainNav, SubNav } from '@/components/nav'
import { ScreenSearch } from '@/components/screen-search'
import { resolveAuth } from '@/modules/auth/context'
import { PRODUCT_LOGO_SRC, PRODUCT_NAME } from '@/modules/shared/product'

/**
 * 業務画面の共通レイアウト。
 *
 * 【ここがメンバー確認の関門】
 *   middleware は「ログインしているか」しか見ない。
 *   「organization_members に登録されているか」の確認はここで行う（要件 4-1）。
 *
 *   仮にここをすり抜けても、RLS により全テーブルが 0 行になるため
 *   データは見えない。二重の防壁になっている。
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const result = await resolveAuth()

  if (!result.ok) {
    if (result.reason === 'not_authenticated') redirect('/login')
    redirect(`/no-access?reason=${encodeURIComponent(result.reason)}`)
  }

  const { context } = result

  /*
    会社設定による機能の出し分け。
    context.settings は resolveAuth() が認証と同じクエリで取っているため、
    ここで渡しても DB への問い合わせは増えない。
  */
  const navProps = {
    role: context.role,
    features: {
      performance: context.settings.performance_enabled,
      payslip: context.settings.payslip_enabled,
      line: context.settings.line_enabled,
    },
  }
  const userName = context.displayName ?? context.email

  return (
    <div className="shell">
      {/*
        上の帯（A 案）: 会社名 ／ メニュー ／ 名前・ログアウト を 1 本にまとめる。
        スマホではメニューを画面の下へ移し、名前・ログアウトは右の人のマークの中にしまう。
      */}
      <header className="app-bar">
        {/*
          左端: サービス名（どの会社でも同じ。ロゴの枠もここ）と、その下に会社名。
          2 行にまとめると、PC でもメニューの幅を削らずに両方を出せる。
        */}
        <div className="app-brand">
          <span className="app-mark" aria-hidden="true">
            {PRODUCT_LOGO_SRC !== null ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={PRODUCT_LOGO_SRC} alt="" width={32} height={32} />
            ) : (
              PRODUCT_NAME.slice(0, 1)
            )}
          </span>
          <span className="app-brand-text">
            <span className="app-product">{PRODUCT_NAME}</span>
            <span className="app-org">
              <strong>{context.organizationName || '（会社名未設定）'}</strong>
              <span className="badge app-role">{roleLabel(context.role)}</span>
            </span>
          </span>
        </div>

        <MainNav {...navProps} />

        <ScreenSearch {...navProps} />

        <div className="app-user">
          <span className="app-user-name">{userName}</span>
          <SignOutButton />
        </div>

        <details className="app-user-menu">
          <summary aria-label="アカウント">
            <svg
              viewBox="0 0 24 24"
              width="22"
              height="22"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 12a4 4 0 1 0 0-8a4 4 0 1 0 0 8" />
              <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
            </svg>
          </summary>
          <div className="app-user-menu-body">
            <strong>{userName}</strong>
            <span className="badge">{roleLabel(context.role)}</span>
            <SignOutButton />
          </div>
        </details>
      </header>

      <SubNav {...navProps} />

      {children}
    </div>
  )
}

function roleLabel(role: string): string {
  switch (role) {
    case 'owner':
      return 'オーナー'
    case 'admin':
      return '管理者'
    case 'member':
      return '一般'
    case 'viewer':
      return '閲覧のみ'
    default:
      return role
  }
}
