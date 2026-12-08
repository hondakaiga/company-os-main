import { redirect } from 'next/navigation'

import { SignOutButton } from '@/app/no-access/sign-out-button'
import { MobileTables } from '@/components/mobile-tables'
import { MainNav, SubNav } from '@/components/nav'
import { ScreenSearch } from '@/components/screen-search'
import { resolveAuth } from '@/modules/auth/context'
import { partnersMasterEnabled } from '@/modules/organizations/settings'
import { PRODUCT_LOGO_ON_DARK_SRC, PRODUCT_LOGO_RATIO, PRODUCT_NAME } from '@/modules/shared/product'
import { accessLabel } from '@/modules/auth/domain/roles'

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
    access: context.access,
    features: {
      performance: context.settings.performance_enabled,
      payslip: context.settings.payslip_enabled,
      line: context.settings.line_enabled,
      performanceMonthly: context.settings.performance_monthly_view,
      performanceWeekly: context.settings.performance_weekly_view,
      performanceLeave: context.settings.performance_leave_request_enabled,
      performanceStoreReports: context.settings.performance_store_reports_enabled,
      invoicesOff: !context.settings.invoice_enabled,
      partnersOff: !partnersMasterEnabled(context.settings),
    },
  }
  const userName = context.displayName ?? context.email

  return (
    <div className="shell">
      {/*
        上の帯: ロゴと会社名 ／ メニュー ／ 名前・ログアウト を 1 本にまとめる（紺の帯。2026-10-26）。
        スマホではメニューを画面の下へ移し、名前・ログアウトは右の人のマークの中にしまう。
      */}
      <header className="app-bar">
        {/* 左端: サービスのロゴ（どの会社でも同じ）と、使っている会社の名前・自分の役割 */}
        <div className="app-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            className="app-logo"
            src={PRODUCT_LOGO_ON_DARK_SRC}
            alt={PRODUCT_NAME}
            width={Math.round(28 * PRODUCT_LOGO_RATIO)}
            height={28}
          />
          <span className="app-org">
            <strong>{context.organizationName || '（会社名未設定）'}</strong>
            <span className="badge app-role">{accessLabel(context.access)}</span>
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
            <span className="badge">{accessLabel(context.access)}</span>
            <SignOutButton />
          </div>
        </details>
      </header>

      <SubNav {...navProps} />

      {children}
      <MobileTables />
    </div>
  )
}
