import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Field, Form, Select, TextInput } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can, ROLE_LABELS } from '@/modules/auth/domain/roles'
import { inviteMember } from '@/modules/members/actions'
import { listMembers } from '@/modules/members/repository'
import { customRoleChoice } from '@/modules/roles/domain/custom-roles'
import { listCustomRoles } from '@/modules/roles/repository'

import { MemberCard } from './member-card'

export const metadata = { title: 'メンバー' }

// 選べるのはオーナーと役職だけ（2026-11-30 利用者の指示「役職を追加しているのでメンバーは削除していいです」。ADR 0036）。
// オーナー以外は全員、オーナーが「役職」で作った役職を付ける（046・ADR 0032）
const ROLE_OPTIONS = [
  // スマホの幅で切れない長さにする（18 文字まで）
  { value: 'owner', label: 'オーナー（承認・給与・設定のすべて）' },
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
  if (!can(context.access, 'organization.manage')) redirect('/settings/no-permission')

  const { tab: tabParam } = await searchParams
  const tab: MembersTab = tabParam === 'stopped' ? 'stopped' : 'active'

  // 役職はどの会社でも使える（046・ADR 0032）
  const [allMembers, customRoles] = await Promise.all([
    listMembers(context.organizationId),
    listCustomRoles(context.organizationId),
  ])
  const roleNameById = new Map(customRoles.map((role) => [role.id, role.name]))
  const activeRoles = customRoles.filter((role) => role.isActive)
  const cardRoleOptions = [
    ...ROLE_OPTIONS,
    ...activeRoles.map((role) => ({ value: customRoleChoice(role.id), label: role.name, group: '役職' })),
  ]
  // 招待の欄: 役職を先に並べる（オーナーは最後。間違えて付けないように初めは「選んでください」）
  const inviteRoleOptions = [
    { value: '', label: '役職を選んでください' },
    ...activeRoles.map((role) => ({ value: customRoleChoice(role.id), label: role.name })),
    ...ROLE_OPTIONS,
  ]
  const activeMembers = allMembers.filter((member) => member.isActive)
  // 役職の無い人（標準のメンバーだったころに招待した人）。役職を付けるまで、経費の申請と実績の登録だけができる
  const withoutRole = activeMembers.filter((member) => member.role !== 'owner' && member.customRoleId === null)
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

      {activeRoles.length === 0 && (
        <p className="notice" role="status">
          役職がまだありません。オーナー以外の人は役職を付けて招待します。先に{' '}
          <Link href="/settings/roles">設定 →「役職」</Link>
          で、会社で使う役職（例: 一般・店長・経理）をすべて作ってください。
        </p>
      )}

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

          <Field
            label="役職"
            name="role"
            required
            hint="その人に付ける役職を選びます（できることは 設定 →「役職」で決めます）。すべての操作を任せる人だけ「オーナー」にします。"
          >
            <Select name="role" defaultValue="" options={inviteRoleOptions} />
          </Field>

          {/* 登録と同時に、アプリのアドレスとはじめ方を本人へ送る（2026-11-01） */}
          <label className="choice">
            <input type="checkbox" name="send_invite" value="on" defaultChecked />
            <span>
              招待のメールを送る（アプリのアドレスとログインのしかた
              {context.settings.line_enabled ? '、LINE の友だち追加のリンク' : ''}を本人に知らせます）
            </span>
          </label>
        </Form>

        {/* 招待の後に決めておくこと。決めないと、提出状況や給与の画面に出てこない */}
        {(context.settings.performance_enabled || context.settings.payslip_enabled) && (
          <p className="hint">
            招待した後に決めておくこと:
            {context.settings.performance_enabled && (
              <>
                {' '}実績を出す人かどうかは <Link href="/performance/submission-settings">提出設定</Link>
              </>
            )}
            {context.settings.performance_enabled && context.settings.payslip_enabled && '、'}
            {context.settings.payslip_enabled && (
              <>
                {' '}給与の雇用区分・振込先は <Link href="/payslips/people">給与 → 人</Link>
              </>
            )}
            {' '}で設定します。
          </p>
        )}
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

        {tab === 'active' && withoutRole.length > 0 && (
          <p className="notice" role="status">
            役職が付いていない人が {withoutRole.length} 名います（{withoutRole.map((member) => member.displayName ?? member.invitedEmail).join('、')}）。
            今は経費の申請と実績の登録だけができます。カードの「ロール・役職」で役職を選んで「変更」を押してください。
          </p>
        )}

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
                displayNameKana={member.displayNameKana}
                role={
                  member.customRoleId !== null
                    ? customRoleChoice(member.customRoleId)
                    : member.role
                }
                roleLabel={
                  member.customRoleId !== null
                    ? (roleNameById.get(member.customRoleId) ?? '役職なし')
                    : member.role === 'member'
                      ? '役職なし'
                      : ROLE_LABELS[member.role]
                }
                isActive={member.isActive}
                hasSignedIn={member.hasSignedIn}
                isSelf={member.id === context.memberId}
                roleOptions={cardRoleOptions}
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
