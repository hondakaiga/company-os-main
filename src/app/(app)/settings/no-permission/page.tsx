import Link from 'next/link'

import { requireMember } from '@/modules/auth/context'

export const metadata = { title: '権限がありません | Company OS' }

export default async function NoPermissionPage() {
  const context = await requireMember()

  return (
    <main>
      <h1>権限がありません</h1>

      <p className="notice error" role="alert">
        この設定を変更できるのは、より上位のロールのメンバーのみです。
      </p>

      <dl className="kv">
        <dt>あなたのロール</dt>
        <dd>{context.role}</dd>
      </dl>

      <p className="muted">
        変更が必要な場合は、組織のオーナーに依頼してください。
      </p>

      <p style={{ marginTop: 24 }}>
        <Link href="/">ホームに戻る</Link>
      </p>
    </main>
  )
}
