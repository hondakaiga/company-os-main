import { redirect } from 'next/navigation'

import { SignOutButton } from '@/app/no-access/sign-out-button'
import { Nav } from '@/components/nav'
import { resolveAuth } from '@/modules/auth/context'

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

  return (
    <div className="shell">
      <header>
        <div>
          <strong>{context.organizationName || 'Company OS'}</strong>{' '}
          <span className="badge">{roleLabel(context.role)}</span>
        </div>
        <div className="muted" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span>{context.displayName ?? context.email}</span>
          <span style={{ width: 120 }}>
            <SignOutButton />
          </span>
        </div>
      </header>

      {/*
        会社設定による機能の出し分け。
        context.settings は resolveAuth() が認証と同じクエリで取っているため、
        ここで渡しても DB への問い合わせは増えない。
      */}
      <Nav
        role={context.role}
        features={{
          performance: context.settings.performance_enabled,
          payslip: context.settings.payslip_enabled,
          line: context.settings.line_enabled,
        }}
      />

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
