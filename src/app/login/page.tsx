import { LoginForm } from './login-form'

export const metadata = { title: 'ログイン | Company OS' }

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const { next } = await searchParams

  return (
    <main className="centered">
      <div className="card">
        <h1>Company OS</h1>
        <p className="muted">会社の Google アカウントでログインしてください。</p>

        <LoginForm next={next ?? '/'} />

        <p className="muted" style={{ marginTop: 24 }}>
          ログインできるのは、管理者があらかじめ登録したメンバーのみです。
          登録されていない場合は管理者にご依頼ください。
        </p>
      </div>
    </main>
  )
}
