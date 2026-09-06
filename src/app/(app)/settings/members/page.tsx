import { redirect } from 'next/navigation'

import { Field, Form, Select, TextInput } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { changeMemberRole, inviteMember, setMemberActive } from '@/modules/members/actions'
import { listMembers } from '@/modules/members/repository'

export const metadata = { title: 'メンバー | Company OS' }

const ROLE_OPTIONS = [
  { value: 'member', label: 'member（経費申請・請求書作成）' },
  { value: 'admin', label: 'admin（承認・精算・請求書送信・マスタ管理）' },
  { value: 'viewer', label: 'viewer（閲覧のみ）' },
  { value: 'owner', label: 'owner（全権限・組織設定の変更）' },
]

export default async function MembersPage() {
  const context = await requireMember()
  if (!can(context.role, 'organization.manage')) redirect('/settings/no-permission')

  const members = await listMembers(context.organizationId)

  return (
    <main>
      <h1>メンバー</h1>

      <p className="muted">
        先にメールアドレスを登録し、本人がその Google アカウントでログインすると利用できるようになります。
        登録されていないアカウントは、Google 認証に成功してもアクセスできません。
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

          <Field label="表示名" name="display_name" hint="未入力の場合、初回ログイン時に Google の氏名が入ります。">
            <TextInput name="display_name" hint />
          </Field>

          <Field label="ロール" name="role" required>
            <Select name="role" defaultValue="member" options={ROLE_OPTIONS} />
          </Field>
        </Form>
      </section>

      <section className="panel">
        <h2>登録済みのメンバー（{members.length} 名）</h2>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>メールアドレス</th>
                <th>表示名</th>
                <th>ロール</th>
                <th>状態</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member.id} className={member.isActive ? undefined : 'inactive'}>
                  <td>{member.invitedEmail}</td>
                  <td>{member.displayName ?? '—'}</td>
                  <td>{member.role}</td>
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
                    <div className="row-actions">
                      <Form action={changeMemberRole} submitLabel="ロール変更">
                        <input type="hidden" name="member_id" value={member.id} />
                        <select name="role" defaultValue={member.role} aria-label={`${member.invitedEmail} のロール`}>
                          {ROLE_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </Form>

                      <Form
                        action={setMemberActive}
                        submitLabel={member.isActive ? '停止する' : '再開する'}
                      >
                        <input type="hidden" name="member_id" value={member.id} />
                        <input type="hidden" name="activate" value={member.isActive ? 'false' : 'true'} />
                      </Form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="muted">
          メンバーは削除せず「停止」します。過去の経費・承認・精算の記録を残す必要があるためです。
        </p>
      </section>
    </main>
  )
}
