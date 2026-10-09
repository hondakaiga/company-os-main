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

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { checkQuota } from '@/modules/line/domain/notification'
import { lineLoginEnvStatus } from '@/modules/line/login-provider'
import { countSentThisMonth, getMyLineAccount, listLineAccounts } from '@/modules/line/repository'
import { listMembers } from '@/modules/members/repository'

import { CheckLineLoginForm, CreateLiffForm, IssueCodeForm, SendTestForm, UnlinkForm } from './link-forms'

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

  // LINE ログインの準備状況（ADR 0014）。URL はこのアプリのものから組み立てる
  const requestHeaders = await headers()
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? ''
  const proto = requestHeaders.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const origin = `${proto}://${host}`
  const env = lineLoginEnvStatus()
  const liffId = context.settings.line_liff_id
  const liffBase = liffId === '' ? null : `https://liff.line.me/${liffId}`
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

          <section className="panel">
            <h2>LINE でのログイン（準備）</h2>
            <p className="muted">
              通知の連携を済ませた人が、LINE でログインできるようにします。上から順に済ませてください。
              手順の詳細は説明書（管理者向け 6-3）にあります。
            </p>
            <ol className="stack">
              <li>
                {env.channelId && env.channelSecret ? '✅' : '⬜'} LINE ログインのチャネルを作り、
                Vercel の環境変数 <code>LINE_LOGIN_CHANNEL_ID</code>・<code>LINE_LOGIN_CHANNEL_SECRET</code> を登録する
                {!(env.channelId && env.channelSecret) && (
                  <div className="hint warning">
                    未登録: {[!env.channelId && 'LINE_LOGIN_CHANNEL_ID', !env.channelSecret && 'LINE_LOGIN_CHANNEL_SECRET'].filter(Boolean).join('・')}
                    （登録したら再デプロイが必要です）
                  </div>
                )}
              </li>
              <li>
                LINE Developers のチャネルの「LINEログイン設定」に、コールバック URL として次を登録する
                <div>
                  <code>{origin}/auth/line/callback</code>
                </div>
              </li>
              <li>
                {liffId !== '' ? '✅' : '⬜'} LIFF アプリを作る（ボタンで自動）
                {liffId === '' ? (
                  env.channelId && env.channelSecret ? <CreateLiffForm /> : <div className="hint">1 が済むと押せるようになります。</div>
                ) : (
                  <div className="hint">LIFF ID: {liffId}</div>
                )}
              </li>
              <li>
                {context.settings.line_login_enabled ? '✅' : '⬜'} 会社設定の「LINE 通知」の欄で
                「LINE でログインできるようにする」をオンにする
              </li>
              <li>
                リッチメニューのリンクを、次の URL に差し替える（LINE Official Account Manager で設定）
                {liffBase === null ? (
                  <div className="hint">3 が済むと、ここに URL が出ます。</div>
                ) : (
                  <ul>
                    <li>ホーム: <code>{liffBase}</code></li>
                    <li>経費を申請: <code>{liffBase}/expenses/new</code></li>
                    <li>交通費: <code>{liffBase}/expenses/transport</code></li>
                    {context.settings.performance_enabled && (
                      <>
                        <li>実績を登録: <code>{liffBase}/performance/new</code></li>
                        <li>出勤予定: <code>{liffBase}/performance/schedule</code></li>
                      </>
                    )}
                  </ul>
                )}
              </li>
            </ol>
            {env.channelId && env.channelSecret && <CheckLineLoginForm />}
          </section>
        </>
      )}
    </>
  )
}
