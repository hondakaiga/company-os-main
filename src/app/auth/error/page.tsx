import Link from 'next/link'

export const metadata = { title: 'ログインに失敗しました | Company OS' }

/**
 * ログイン中に Google / Supabase 側でエラーが起きた場合の画面。
 *
 * 【LINE 経由のログインについて】
 *   LINE アプリの内蔵ブラウザ（WebView）から開くと、Google が OAuth をブロックし
 *   `disallowed_useragent` というエラーになる。
 *   リッチメニューの URL に ?openExternalBrowser=1 を付けて外部ブラウザで
 *   開かせる必要がある（docs/decisions/0003-line-external-browser.md）。
 *   利用者が自力で対処できるよう、その場合の案内をここに出す。
 */
export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>
}) {
  const { reason } = await searchParams
  const isWebViewBlocked = (reason ?? '').includes('disallowed_useragent')

  return (
    <main className="centered">
      <div className="card">
        <h1>ログインに失敗しました</h1>

        {isWebViewBlocked ? (
          <>
            <p className="notice error" role="alert">
              このアプリ内ブラウザでは Google ログインを利用できません。
            </p>
            <p>
              LINE などのアプリ内ブラウザから開いている場合、Google の仕様により
              ログインできません。ページを <strong>Safari や Chrome で開き直して</strong>
              からログインしてください。
            </p>
            <p className="muted">
              画面右上や下部のメニューから「ブラウザで開く」を選ぶと切り替えられます。
            </p>
          </>
        ) : (
          <>
            <p className="notice error" role="alert">
              {reason ?? '原因を特定できませんでした。'}
            </p>
            <p className="muted">
              しばらく待ってからもう一度お試しください。繰り返す場合は管理者にお問い合わせください。
            </p>
          </>
        )}

        <p style={{ marginTop: 24 }}>
          <Link href="/login">ログイン画面に戻る</Link>
        </p>
      </div>
    </main>
  )
}
