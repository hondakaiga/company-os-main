import { redirect } from 'next/navigation'

import { Form } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import {
  can,
  CAPABILITY_DETAILS,
  CAPABILITY_GROUPS,
  CAPABILITY_LABELS,
  impliedCapabilities,
  type Capability,
} from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { createRoleAction, updateRoleAction } from '@/modules/roles/actions'
import { ROLE_NAME_MAX } from '@/modules/roles/domain/custom-roles'
import { listCustomRoles } from '@/modules/roles/repository'

export const metadata = { title: '役職' }

/**
 * 会社ごとの役職（ADR 0030・0032）。どの会社でも、オーナーが開ける（046 で鍵をやめた）。
 *
 * 【1 つの画面に全部の役職を並べる理由】
 *   役職どうしを見比べながら決めることが多い（店長とリーダーの違いなど）。
 *   役職は多くても数個なので、開いたまま並べて、それぞれの「保存」で直す。
 */
export default async function RolesPage() {
  const context = await requireMember()
  if (!can(context.access, 'organization.manage')) redirect('/settings/no-permission')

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
        自分の経費・実績・給与明細は、役職に関係なく見られます。請求書・取引先は、ここで選んだ人だけが見られます
        （「請求書を作る」だけの人は、自分が作った請求書だけ）。
        役職はメンバーの画面の「ロール・役職」で付けます。オーナーは常にすべてでき、役職は付けません。
        オーナー以外の人は全員、どれかの役職を付けます。会社で使う役職を、先にすべて作ってください。
      </p>

      {/* それぞれのできることで、具体的に何ができ・何が見えるか（2026-11-30 利用者の指示） */}
      <details className="more role-details">
        <summary>それぞれの「できること」で、できる操作と見られる画面</summary>
        {CAPABILITY_GROUPS.map((group) => (
          <section key={group.label} className="role-detail-group">
            <h3>{group.label}</h3>
            <dl>
              {group.capabilities.map((capability) => (
                <div key={capability}>
                  <dt>{CAPABILITY_LABELS[capability]}</dt>
                  <dd>{CAPABILITY_DETAILS[capability]}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="hint">どの役職でも、自分の経費・実績・給与明細は見られます。会社設定・メンバー・役職はオーナーだけです。</p>
      </details>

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

      <section className="panel">
        <h2>一緒に付くもの</h2>
        <p className="muted">
          操作に要る「見る」「作る」は、操作を選ぶと一緒に付きます（見られない画面で承認する、ということが起きないように）。保存した役職には「一緒にできること」として出ます。
        </p>
        <ul className="role-implied-list">
          <li>経費を承認する・ほかの人の経費を代わりに入れる・精算する → 経費・精算の全員分を見る（承認と代わりに入れるは、経費の申請も）</li>
          <li>請求書を承認・送信する → 請求書を作る・全員分を見る・メール送信の記録を見る</li>
          <li>入金を記録する → 請求書の全員分・未入金を見る</li>
          <li>実績を代わりに登録する・提出設定を決める → 実績の全員分を見る・実績を登録する</li>
          <li>提出設定を決める → シフト表を取り込む（全員の出勤予定を 1 人ずつ入れられる人は、まとめて入れることもできる）</li>
          <li>給与明細を作る・年末調整 → 給与明細の全員分を見る・人ごとの給与設定を見る・直す</li>
          <li>月次集計・CSV を出す は、経費・実績の全員分を見られる役職で使います（全員分を見られないと、集計の画面は開けません）</li>
        </ul>
        <p className="muted">直した内容は、その役職の人の次の操作から反映されます。直したことは監査ログに残ります。</p>
      </section>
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

      {/* 保存した役職: 選んだ操作から一緒に付くもの（承認 → 経費の全員分を見る など。047） */}
      {sortOrder !== undefined && impliedCapabilities(capabilities).length > 0 && (
        <p className="hint role-implied">
          一緒にできること: {impliedCapabilities(capabilities).map((capability) => CAPABILITY_LABELS[capability]).join('、')}
        </p>
      )}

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
