import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Field, Form, Select, TextInput } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  changeMemberDisplayName,
  changeMemberRole,
  inviteMember,
  setMemberActive,
} from '@/modules/members/actions'
import { listMembers } from '@/modules/members/repository'

export const metadata = { title: 'メンバー | Company OS' }

const ROLE_OPTIONS = [
  { value: 'member', label: 'member（経費申請・請求書作成）' },
  { value: 'admin', label: 'admin（承認・精算・請求書送信・マスタ管理）' },
  { value: 'viewer', label: 'viewer（閲覧のみ）' },
  { value: 'owner', label: 'owner（全権限・組織設定の変更）' },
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
        先にメールアドレスを登録し、本人がその Google
        アカウントでログインすると利用できるようになります。 登録されていないアカウントは、Google
        認証に成功してもアクセスできません。
      </p>

      <section className="panel">
        <h2>メンバーを招待する</h2>
        <Form action={inviteMember} submitLabel="招待する">
          <Field
            label="メールアドレス"
            name="email"
            required
            hint="本人がログインに使う Google アカウントのメールアドレスと完全に一致させてください。"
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
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>メールアドレス</th>
                  <th>表示名</th>
                  <th>状態</th>
                  <th>ロールと操作</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.id} className={member.isActive ? undefined : 'inactive'}>
                    <td className="member-email">{member.invitedEmail}</td>
                    <td className="member-inline">
                      {/* 表示名はいつでも変えられる。経費・実績・給与明細などの画面に出る名前 */}
                      <Form action={changeMemberDisplayName} submitLabel="変更">
                        <input type="hidden" name="member_id" value={member.id} />
                        <input
                          name="display_name"
                          defaultValue={member.displayName ?? ''}
                          placeholder="例: 山田 太郎"
                          maxLength={50}
                          aria-label={`${member.invitedEmail} の表示名`}
                        />
                      </Form>
                    </td>
                    <td>
                      {!member.isActive ? (
                        <span className="badge">停止中</span>
                      ) : member.hasSignedIn ? (
                        <span className="badge">利用中</span>
                      ) : (
                        <span className="badge">招待済み・未ログイン</span>
                      )}
                    </td>
                    <td>
                      <div className="member-actions">
                        <Form action={changeMemberRole} submitLabel="ロール変更">
                          <input type="hidden" name="member_id" value={member.id} />
                          <select
                            name="role"
                            defaultValue={member.role}
                            aria-label={`${member.invitedEmail} のロール`}
                          >
                            {/* 表の中では短い名前にする（説明は招待欄の選択肢と 0 章にある） */}
                            {ROLE_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.value}
                              </option>
                            ))}
                          </select>
                        </Form>

                        <Form
                          action={setMemberActive}
                          submitLabel={member.isActive ? '停止する' : '再開する'}
                        >
                          <input type="hidden" name="member_id" value={member.id} />
                          <input
                            type="hidden"
                            name="activate"
                            value={member.isActive ? 'false' : 'true'}
                          />
                        </Form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
