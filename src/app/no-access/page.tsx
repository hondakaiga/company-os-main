import { accessDeniedMessage, type AccessDeniedReason } from '@/modules/auth/domain/access'

import { SignOutButton } from './sign-out-button'

export const metadata = { title: 'アクセスできません | Company OS' }

const KNOWN_REASONS: readonly AccessDeniedReason[] = [
  'not_a_member',
  'membership_inactive',
  'email_domain_not_allowed',
  'google_login_disabled',
]

function isKnownReason(value: string | undefined): value is AccessDeniedReason {
  return value !== undefined && (KNOWN_REASONS as readonly string[]).includes(value)
}

export default async function NoAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; email?: string }>
}) {
  const { reason, email } = await searchParams

  const message = isKnownReason(reason)
    ? accessDeniedMessage(reason)
    : 'このアカウントではアクセスできません。管理者にお問い合わせください。'

  return (
    <main className="centered">
      <div className="card">
        <h1>アクセスできません</h1>

        <p className="notice error" role="alert">
          {message}
        </p>

        {email !== undefined && email !== '' && (
          <dl className="kv" style={{ marginBottom: 24 }}>
            <dt>ログイン中のアカウント</dt>
            <dd>{email}</dd>
          </dl>
        )}

        <p className="muted">
          別のアカウントでログインし直す場合は、いったんログアウトしてください。
          会社のアカウントと個人のアカウントを取り違えていることがあります。
        </p>

        <div style={{ marginTop: 16 }}>
          <SignOutButton />
        </div>
      </div>
    </main>
  )
}
