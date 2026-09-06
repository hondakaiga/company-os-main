import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'

export const metadata = { title: 'ホーム | Company OS' }

/**
 * ホーム画面。
 *
 * Phase 1 のステップ 2（認証）時点では、ログインしたユーザーの
 * 組織・ロール・会社設定が正しく解決できていることを確認するための画面。
 * ステップ 10 でダッシュボード（要件 5-6 の指標）に置き換える。
 */
export default async function HomePage() {
  const context = await requireMember()

  const capabilities = [
    { key: 'expense.create', label: '経費を申請する' },
    { key: 'expense.approve', label: '経費を承認する' },
    { key: 'settlement.execute', label: '精算を実行する' },
    { key: 'invoice.create', label: '請求書を作成する' },
    { key: 'invoice.send', label: '請求書を送信する' },
    { key: 'master.manage', label: 'マスタを管理する' },
    { key: 'organization.manage', label: '組織設定を変更する' },
  ] as const

  return (
    <main>
      <h1>ホーム</h1>

      <p className="muted">
        Phase 1 は構築中です。現在は認証と権限の解決までが動作します。
      </p>

      <section style={{ marginTop: 32 }}>
        <h2 style={{ fontSize: '1.05rem' }}>ログイン情報</h2>
        <dl className="kv">
          <dt>組織</dt>
          <dd>{context.organizationName}</dd>
          <dt>メールアドレス</dt>
          <dd>{context.email}</dd>
          <dt>ロール</dt>
          <dd>{context.role}</dd>
        </dl>
      </section>

      <section style={{ marginTop: 32 }}>
        <h2 style={{ fontSize: '1.05rem' }}>このロールでできること</h2>
        <ul>
          {capabilities.map((capability) => (
            <li key={capability.key}>
              {capability.label}: {can(context.role, capability.key) ? '可' : '不可'}
            </li>
          ))}
        </ul>
      </section>

      <section style={{ marginTop: 32 }}>
        <h2 style={{ fontSize: '1.05rem' }}>会社設定（抜粋）</h2>
        <p className="muted">
          これらの値はコードではなく DB に保存されています。管理画面から変更できます。
        </p>
        <dl className="kv">
          <dt>消費税の端数処理</dt>
          <dd>{context.settings.tax_round}</dd>
          <dt>請求書番号の接頭辞</dt>
          <dd>{context.settings.invoice_number_prefix}</dd>
          <dt>登録番号</dt>
          <dd>{context.settings.invoice_registration_number ?? '未設定'}</dd>
          <dt>領収書の入力期限</dt>
          <dd>{context.settings.receipt_input_limit_days} 日</dd>
          <dt>自己承認</dt>
          <dd>{context.settings.allow_self_approval ? '許可' : '禁止'}</dd>
        </dl>
      </section>
    </main>
  )
}
