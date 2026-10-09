/**
 * LINE 連携。
 *
 * 【本人が自分で連携する】
 *   管理者が全員の LINE ID を集めて回る運用は、人数が増えると必ず止まる。
 *   本人が 6 桁のコードを出し、公式アカウントのトークに送るだけで終わるようにした。
 *
 * 【管理者には全員の状況と残り通数を見せる】
 *   「通知が来ない」の原因はたいてい未連携かブロックで、
 *   どちらも管理者がこの画面を見れば分かる。
 *   無料枠（既定 200 通）の残りも同じ画面に出す。上限に達すると静かに止まるため。
 */

import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { checkQuota } from '@/modules/line/domain/notification'
import { countSentThisMonth, getMyLineAccount, listLineAccounts } from '@/modules/line/repository'
import { listMembers } from '@/modules/members/repository'

import { IssueCodeForm, SendTestForm, UnlinkForm } from './link-forms'

export const metadata = { title: 'LINE 連携 | Company OS' }

const STATUS_LABELS: Record<string, string> = {
  pending: 'コード発行済み（未連携）',
  linked: '連携済み',
  unlinked: '未連携',
  blocked: 'ブロックされています',
}

function isFresh(expiresAt: string | null): boolean {
  if (expiresAt === null) return false
  return new Date(expiresAt).getTime() > Date.now()
}

export default async function LinePage() {
  const context = await requireMember()
  if (!context.settings.line_enabled) redirect('/settings/no-permission')

  const isAdmin = can(context.role, 'organization.manage')

  const mine = await getMyLineAccount(context.organizationId, context.memberId)
  const addFriendUrl = context.settings.line_add_friend_url.trim()

  const code = mine !== null && isFresh(mine.linkCodeExpiresAt) ? mine.linkCode : null
  const linked = mine?.status === 'linked'

  const [accounts, members, used] = isAdmin
    ? await Promise.all([
        listLineAccounts(context.organizationId),
        listMembers(context.organizationId),
        countSentThisMonth(context.organizationId),
      ])
    : [[], [], 0]

  const quota = checkQuota(used, context.settings.line_monthly_quota)
  const nameOf = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail ?? '—']),
  )

  return (
    <>
      <h1>LINE 連携</h1>

      <section className="panel">
        <h2>自分の状態</h2>
        <dl className="kv">
          <dt>状態</dt>
          <dd>{STATUS_LABELS[mine?.status ?? 'unlinked'] ?? '未連携'}</dd>
          {mine?.displayName !== null && mine?.displayName !== undefined && (
            <>
              <dt>LINE の表示名</dt>
              <dd>{mine.displayName}</dd>
            </>
          )}
        </dl>

        {linked ? (
          <>
            <p className="muted">
              通知が届く状態です。届かなくなった場合は、公式アカウントをブロックしていないかご確認ください。
            </p>
            {isAdmin && <SendTestForm />}
            <UnlinkForm memberId={context.memberId} label="連携を解除する" />
          </>
        ) : (
          <>
            <ol>
              <li>
                公式アカウントを友だち追加する
                {addFriendUrl === '' ? (
                  <span className="muted">
                    （友だち追加の URL が未設定です。管理者に設定を依頼してください）
                  </span>
                ) : (
                  <>
                    {' — '}
                    <a href={addFriendUrl} target="_blank" rel="noreferrer">
                      友だち追加はこちら
                    </a>
                  </>
                )}
              </li>
              <li>下のボタンで 6 桁のコードを出す</li>
              <li>そのコードを公式アカウントのトークに送る</li>
            </ol>
            <p className="hint">コードは 10 分で切れます。切れたら出し直してください。</p>
            <IssueCodeForm code={code} />
          </>
        )}
      </section>

      {isAdmin && (
        <>
          <section className="panel">
            <h2>今月の送信数</h2>
            <div className="stat-grid">
              <div className="stat">
                <div className="stat-label">送信済み</div>
                <div className="stat-value">{quota.used}</div>
              </div>
              <div className="stat">
                <div className="stat-label">上限</div>
                <div className="stat-value">{quota.quota}</div>
              </div>
              <div className={quota.state === 'ok' ? 'stat' : 'stat emphasise'}>
                <div className="stat-label">残り</div>
                <div className="stat-value">{quota.remaining}</div>
              </div>
            </div>
            {quota.state === 'exhausted' && (
              <p className="notice error">
                今月の上限に達しました。これ以上は送信せず、記録だけ残します。
                上限は会社設定で変更できます（公式アカウントの無料プランは月 200 通までです）。
              </p>
            )}
            {quota.state === 'warning' && (
              <p className="notice">
                残りが少なくなっています。通知する出来事を絞るか、上限の見直しをご検討ください。
              </p>
            )}
          </section>

          <section className="panel">
            <h2>全員の連携状況</h2>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>メンバー</th>
                    <th>状態</th>
                    <th>LINE の表示名</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const account = accounts.find((row) => row.memberId === member.id)
                    return (
                      <tr key={member.id}>
                        <td>{nameOf.get(member.id)}</td>
                        <td>{STATUS_LABELS[account?.status ?? 'unlinked'] ?? '未連携'}</td>
                        <td>{account?.displayName ?? '—'}</td>
                        <td className="row-actions">
                          {account?.status === 'linked' || account?.status === 'blocked' ? (
                            <UnlinkForm memberId={member.id} label="解除" />
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="hint">
              連携は本人が行います。管理者が代わりに連携することはできません（本人の LINE
              でしかコードを送れないため）。
            </p>
          </section>
        </>
      )}
    </>
  )
}
