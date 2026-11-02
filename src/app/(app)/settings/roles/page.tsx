import { redirect } from 'next/navigation'

import { Form } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can, CAPABILITY_GROUPS, CAPABILITY_LABELS, type Capability } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { createRoleAction, updateRoleAction } from '@/modules/roles/actions'
import { ROLE_NAME_MAX } from '@/modules/roles/domain/custom-roles'
import { listCustomRoles } from '@/modules/roles/repository'

export const metadata = { title: '役職' }

/**
 * 会社ごとの役職（ADR 0030）。有料オプションの鍵（custom_roles）のある会社のオーナーだけが開ける。
 *
 * 【1 つの画面に全部の役職を並べる理由】
 *   役職どうしを見比べながら決めることが多い（店長とリーダーの違いなど）。
 *   役職は多くても数個なので、開いたまま並べて、それぞれの「保存」で直す。
 */
export default async function RolesPage() {
  const context = await requireMember()
  if (!can(context.access, 'organization.manage')) redirect('/settings/no-permission')
  if (!context.licensedFeatures.has('custom_roles')) redirect('/settings/no-permission')

  const [roles, members] = await Promise.all([
    listCustomRoles(context.organizationId),
    listMembers(context.organizationId),
  ])
  const countByRole = new Map<string, number>()
  for (const member of members) {
    if (!member.isActive || member.customRoleId === null) continue
    countByRole.set(member.customRoleId, (countByRole.get(member.customRoleId) ?? 0) + 1)
  }

  return (
    <main>
      <h1>役職</h1>
      <p className="muted">
        役職ごとに、できることを選びます。役職を付けた人は、ここで選んだ操作だけができます。
        自分の経費・実績・給与明細と、請求書・取引先・受け取った請求書の一覧は、役職に関係なく見られます（会社のメンバー全員が見られる画面のため）。
        役職はメンバーの画面の「ロール・役職」で付けます。オーナーは常にすべてでき、役職は付けません。
      </p>

      <section className="panel">
        <h2>役職を追加する</h2>
        <Form action={createRoleAction} submitLabel="追加する">
          <RoleFields idPrefix="new" />
        </Form>
      </section>

      {roles.length === 0 ? (
        <p className="muted">まだ役職がありません。上の「役職を追加する」から作ってください。</p>
      ) : (
        roles.map((role) => (
          <section key={role.id} className={role.isActive ? 'panel role-panel' : 'panel role-panel is-stopped'}>
            <header className="role-panel-head">
              <h2>{role.name}</h2>
              <span className="badge">{countByRole.get(role.id) ?? 0} 名</span>
              {!role.isActive && <span className="badge member-status-muted">使っていない</span>}
            </header>
            <Form action={updateRoleAction} submitLabel="保存する">
              <input type="hidden" name="role_id" value={role.id} />
              <RoleFields
                idPrefix={role.id}
                name={role.name}
                capabilities={role.capabilities}
                sortOrder={role.sortOrder}
                isActive={role.isActive}
              />
            </Form>
          </section>
        ))
      )}

      <p className="muted">
        「承認・差し戻す」「精算する」を選ぶと経費の全員分を、「代理入力・過去の修正・提出設定」を選ぶと実績の全員分を、
        「請求書を承認・送信する」を選ぶと未入金の一覧を、それぞれ見られるようになります。また、「承認・差し戻す」は経費の申請を、
        「代理入力」は実績の登録を、「請求書を承認・送信する」は請求書を作ることを含みます（操作に要るため）。
        直した内容は、その役職の人の次の操作から反映されます。直したことは監査ログに残ります。
      </p>
    </main>
  )
}

function RoleFields({
  idPrefix,
  name = '',
  capabilities = [],
  sortOrder,
  isActive,
}: {
  idPrefix: string
  name?: string
  capabilities?: readonly Capability[]
  sortOrder?: number
  isActive?: boolean
}) {
  const nameId = `${idPrefix}-name`
  return (
    <>
      <div className="field">
        <label htmlFor={nameId}>
          役職の名前 <span className="required">※必須</span>
        </label>
        <input id={nameId} name="name" type="text" defaultValue={name} maxLength={ROLE_NAME_MAX} placeholder="例: 店長" required />
      </div>

      {CAPABILITY_GROUPS.map((group) => (
        <fieldset key={group.label} className="field">
          <legend>{group.label}</legend>
          <div className="role-caps">
            {group.capabilities.map((capability) => (
              <label key={capability} className="choice">
                <input
                  type="checkbox"
                  name={`cap_${capability}`}
                  value="on"
                  defaultChecked={capabilities.includes(capability)}
                />
                <span>{CAPABILITY_LABELS[capability]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}

      {sortOrder !== undefined && (
        <div className="role-panel-foot">
          <div className="field role-order">
            <label htmlFor={`${idPrefix}-order`}>並び順</label>
            <input id={`${idPrefix}-order`} name="sort_order" type="number" min={0} max={999} defaultValue={sortOrder} />
          </div>
          <label className="choice">
            <input type="checkbox" name="is_active" value="on" defaultChecked={isActive === true} />
            <span>この役職を使う</span>
          </label>
        </div>
      )}
    </>
  )
}
