import Link from 'next/link'

export const metadata = { title: 'Company OS について' }

/**
 * アプリのホームページ（ログイン前に誰でも開ける）。
 *
 * Google のログイン設定を「外部・本番環境」にするには、ホームページとプライバシーポリシーの
 * URL を登録する必要がある（Google の決まり）。そのためのページ。
 * 会社ごとに変わる値は書かない（どの会社の環境でも同じ内容で正しいようにする）。
 */
export default function AboutPage() {
  return (
    <main className="centered">
      <div className="card" style={{ maxWidth: 720 }}>
        <h1>Company OS</h1>
        <p>
          Company OS は、会社の中で使う業務アプリです。経費の申請と承認・精算、交通費、
          請求書の作成と送付、入金の管理、給与明細の配布、日々の実績の登録をまとめて扱います。
        </p>
        <p>
          使えるのは、それぞれの会社の管理者があらかじめメンバーとして登録した人だけです。
          Google アカウント、または連携済みの LINE でログインします。
        </p>

        <h2>リンク</h2>
        <ul>
          <li>
            <Link href="/login">ログイン</Link>
          </li>
          <li>
            <Link href="/privacy">プライバシーポリシー</Link>
          </li>
        </ul>

        <p className="muted" style={{ marginTop: 24 }}>
          アプリについてのお問い合わせは、ご所属の会社の管理者にお願いします。
        </p>
      </div>
    </main>
  )
}
