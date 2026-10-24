import Link from 'next/link'

import { requireMember } from '@/modules/auth/context'
import { ROLE_LABELS } from '@/modules/auth/domain/roles'

export const metadata = { title: '権限がありません | Company OS' }

export default async function NoPermissionPage() {
  const context = await requireMember()

  return (
    <main>
      <h1>権限がありません</h1>

      <p className="notice error" role="alert">
        この画面は、あなたのロールでは使えません（メニューにも出ない画面です）。
      </p>

      <dl className="kv">
        <dt>あなたのロール</dt>
        <dd>{ROLE_LABELS[context.role]}</dd>
      </dl>

      <p className="muted">
        使う必要がある場合は、管理者かオーナーに依頼してください。
      </p>

      <p style={{ marginTop: 24 }}>
        <Link href="/">ホームに戻る</Link>
      </p>
    </main>
  )
}
