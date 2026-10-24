import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Field, Form, Select, TextInput } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { inviteMember } from '@/modules/members/actions'
import { listMembers } from '@/modules/members/repository'

import { MemberCard } from './member-card'

export const metadata = { title: 'メンバー | Company OS' }

const ROLE_OPTIONS = [
  { value: 'member', label: 'メンバー（経費の申請・請求書の作成）' },
  { value: 'admin', label: '管理者（承認・精算・請求書の送信・マスタ）' },
  { value: 'viewer', label: '閲覧のみ' },
  { value: 'owner', label: 'オーナー（すべての操作・会社設定）' },
]

/**
 * 一覧は「メンバー」（利用中・招待済み）と「停止中」のタブに分ける。
 * 停止した人は記録を残すため消さないので、混ぜておくと年々一覧が読みにくくなる。
 */
type MembersTab = 'active' | 'stopped'

export default async function MembersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>
}) {
  const context = await requireMember()
  if (!can(context.role, 'organization.manage')) redirect('/settings/no-permission')

  const { tab: tabParam } = await searchParams
  const tab: MembersTab = tabParam === 'stopped' ? 'stopped' : 'active'

  const allMembers = await listMembers(context.organizationId)
  const activeMembers = allMembers.filter((member) => member.isActive)
  const stoppedMembers = allMembers.filter((member) => !member.isActive)
  const members = tab === 'stopped' ? stoppedMembers : activeMembers

  return (
    <main>
      <h1>メンバー</h1>

      <p className="muted">
        先にメールアドレスを登録すると、本人がそのアドレスでログインできるようになります（ログイン画面でアドレスを入れると、
        そのアドレスに 6 桁のコードが届きます）。アドレスは Gmail・会社のメール・携帯のメールなど、どれでも登録できます。
        登録されていないアドレスにはコードが送られず、ログインできません。
      </p>

      <section className="panel">
        <h2>メンバーを招待する</h2>
        <Form action={inviteMember} submitLabel="招待する">
          <Field
            label="メールアドレス"
            name="email"
            required
            hint="本人がログインに使うメールアドレスです（ログインのコードがここに届きます）。1 文字でも違うとログインできません。家族や同僚と共有しているアドレスは避けてください。"
          >
            <TextInput name="email" type="email" required hint />
          </Field>

          <Field
            label="表示名"
            name="display_name"
            hint="未入力の場合はメールアドレスで表示されます。あとから一覧でいつでも変えられます。"
          >
            <TextInput name="display_name" hint />
          </Field>

          <Field label="ロール" name="role" required>
            <Select name="role" defaultValue="member" options={ROLE_OPTIONS} />
          </Field>
        </Form>
      </section>

      <section className="panel">
        <nav className="page-tabs" aria-label="メンバーの一覧の切り替え">
          <Link
            href="/settings/members"
            aria-current={tab === 'active' ? 'page' : undefined}
            prefetch={false}
          >
            メンバー（{activeMembers.length} 名）
          </Link>
          <Link
            href="/settings/members?tab=stopped"
            aria-current={tab === 'stopped' ? 'page' : undefined}
            prefetch={false}
          >
            停止中（{stoppedMembers.length} 名）
          </Link>
        </nav>

        {members.length === 0 ? (
          <p className="muted">
            {tab === 'stopped' ? '停止中のメンバーはいません。' : '利用中のメンバーはいません。'}
          </p>
        ) : (
          <div className="member-grid">
            {members.map((member) => (
              <MemberCard
                key={member.id}
                id={member.id}
                email={member.invitedEmail}
                displayName={member.displayName}
                role={member.role}
                isActive={member.isActive}
                hasSignedIn={member.hasSignedIn}
                isSelf={member.id === context.memberId}
                roleOptions={ROLE_OPTIONS}
              />
            ))}
          </div>
        )}

        <p className="muted">
          {tab === 'stopped'
            ? '「再開する」を押すと「メンバー」のタブに戻り、また使えるようになります。停止中の人はログインできません。'
            : 'メンバーは削除せず「停止」します。過去の経費・承認・精算の記録を残す必要があるためです。停止した人は「停止中」のタブに移ります。'}
        </p>
      </section>
    </main>
  )
}
