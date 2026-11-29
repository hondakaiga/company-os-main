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
import QRCode from 'qrcode'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { checkQuota } from '@/modules/line/domain/notification'
import { resolveLineLoginConfig } from '@/modules/line/login-provider'
import { countSentThisMonth, getMyLineAccount, listLineAccounts } from '@/modules/line/repository'
import { listMembers } from '@/modules/members/repository'

import { IssueCodeForm, SendTestForm, UnlinkForm } from './link-forms'

export const metadata = { title: 'LINE 連携' }

const STATUS_LABELS: Record<string, string> = {
  pending: 'コード発行済み（未連携）',
  linked: '連携済み',
  unlinked: '未連携',
  blocked: 'ブロックされています',
}

/**
 * 友だち追加の URL を QR コード（SVG）にする。
 * PC で開いた人がスマホで読み取れるようにするため。https の URL だけを扱う。
 */
async function friendQr(url: string): Promise<string | null> {
  if (!/^https:\/\//.test(url)) return null
  try {
    return await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
  } catch {
    return null
  }
}

/**
 * 友だち追加の URL から、公式アカウントの ID（@xxxx）を取り出す。
 * コードを LINE のトークに入れた状態で開くリンク（oaMessage）に使う。短縮 URL（lin.ee）からは取れない。
 */
function basicIdOf(url: string): string | null {
  const match = /line\.me\/R\/ti\/p\/((?:@|%40)[\w.-]+)/i.exec(url)
  return match?.[1] === undefined ? null : decodeURIComponent(match[1])
}

function isFresh(expiresAt: string | null): boolean {
  if (expiresAt === null) return false
  return new Date(expiresAt).getTime() > Date.now()
}

export default async function LinePage({
  searchParams,
}: {
  /** line=linked … 「LINE で連携する」から戻ってきて、つながった */
  searchParams: Promise<{ line?: string }>
}) {
  const { line } = await searchParams
  const context = await requireMember()
  if (!context.settings.line_enabled) redirect('/settings/no-permission')

  const isAdmin = can(context.access, 'organization.manage')

  const mine = await getMyLineAccount(context.organizationId, context.memberId)
  const addFriendUrl = context.settings.line_add_friend_url.trim()

  const code = mine !== null && isFresh(mine.linkCodeExpiresAt) ? mine.linkCode : null
  // LINE ログインのチャネルがあれば、ボタン 1 つでつなげる（友だち追加も同じ流れで出る）（2026-11-01）
  const oneTap = resolveLineLoginConfig() !== null
  const basicId = basicIdOf(addFriendUrl)
  const linked = mine?.status === 'linked'

  const [accounts, members, used] = isAdmin
    ? await Promise.all([
        listLineAccounts(context.organizationId),
        listMembers(context.organizationId),
        countSentThisMonth(context.organizationId),
      ])
    : [[], [], 0]

  const quota = checkQuota(used, context.settings.line_monthly_quota)

  const qr = await friendQr(addFriendUrl)
  const nameOf = new Map(
    members.map((member) => [member.id, member.displayName ?? member.invitedEmail ?? '—']),
  )

  return (
    <>
      <h1>LINE 連携</h1>

      {line === 'linked' && linked && (
        <p className="notice success" role="status">
          LINE とつながりました。これから通知はこの LINE に届きます。公式アカウントを友だち追加していない場合は、追加してください。
        </p>
      )}

      {/* 公式アカウントと自分の連携。社員にはこの枠だけが出る */}
      <section className="panel line-join">
        <div className="line-join-friend">
          {addFriendUrl === '' ? (
            <p className="muted">
              公式アカウントの友だち追加 URL がまだ設定されていません。
              {isAdmin
                ? '会社設定の「LINE 通知」で設定してください。'
                : '管理者に設定を依頼してください。'}
            </p>
          ) : (
            <>
              {qr !== null && (
                <div
                  className="line-qr"
                  role="img"
                  aria-label="公式アカウントの友だち追加の QR コード"
                  dangerouslySetInnerHTML={{ __html: qr }}
                />
              )}
              <a
                className="button line-friend-button"
                href={addFriendUrl}
                target="_blank"
                rel="noreferrer"
              >
                友だち追加する
              </a>
              <p className="hint line-qr-hint-pc">PC ではスマホで QR コードを読み取ってください。</p>
              <p className="hint line-qr-hint-phone">
                この QR コードはスクリーンショットで保存して配れます。読み取る人は、LINE の QR コードリーダーで保存した写真を選んでください。
              </p>
            </>
          )}
        </div>

        <div className="line-join-steps">
          {linked ? (
            <>
              <h2>連携済みです</h2>
              <p className="muted">
                {mine?.displayName !== null && mine?.displayName !== undefined
                  ? `LINE「${mine.displayName}」に通知が届きます。`
                  : '通知が届く状態です。'}
                届かなくなったときは、公式アカウントをブロックしていないか確かめてください。
              </p>
              <div className="line-join-actions">
                {isAdmin && <SendTestForm />}
                <UnlinkForm memberId={context.memberId} label="連携を解除する" />
              </div>
              {isAdmin && (
                <p className="hint">
                  テスト送信は、自分の LINE へ 1 通だけ送って届くかを確かめます（無料枠を 1
                  通使います）。
                </p>
              )}
            </>
          ) : (
            <>
              <h2>通知を受け取るまで（1 回だけ）</h2>
              {oneTap ? (
                <>
                  <p>
                    下のボタンを押すと LINE が開きます。<strong>「許可する」</strong>と、公式アカウントの
                    <strong>「友だち追加」</strong>を押せば終わりです。
                  </p>
                  <a className="button" href="/auth/line?mode=link&next=%2Fsettings%2Fline">
                    LINE で連携する
                  </a>
                </>
              ) : (
                <>
                  <ol className="line-steps">
                    <li>公式アカウントを友だち追加する</li>
                    <li>下のボタンで 6 桁のコードを出す</li>
                    <li>そのコードを公式アカウントのトークに送る</li>
                  </ol>
                  <IssueCodeForm code={code} basicId={basicId} />
                  <p className="hint">コードは 10 分で切れます。切れたら出し直してください。</p>
                </>
              )}
              <p className="hint">
                私用の LINE で構いません。LINE に登録したメールアドレスは使いません（アプリのアドレスと違っていて構いません）。
                アプリでできることは、会社が登録したあなたの役割で決まります。
              </p>
              {oneTap && (
                <details className="more">
                  <summary>うまくいかないときは、コードで連携する</summary>
                  <div className="stack" style={{ marginTop: 12 }}>
                    <ol className="line-steps">
                      <li>公式アカウントを友だち追加する</li>
                      <li>下のボタンで 6 桁のコードを出す</li>
                      <li>そのコードを公式アカウントのトークに送る</li>
                    </ol>
                    <IssueCodeForm code={code} basicId={basicId} />
                    <p className="hint">コードは 10 分で切れます。切れたら出し直してください。</p>
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      </section>

      {isAdmin && (
        <section className="panel">
          <div className="line-admin-head">
            <h2>全員の連携状況</h2>
            <p className={quota.state === 'ok' ? 'line-quota' : 'line-quota is-low'}>
              今月の通知 <strong>{quota.used}</strong> / {quota.quota} 通（残り {quota.remaining}）
            </p>
          </div>

          {quota.state === 'exhausted' && (
            <p className="notice error">
              今月の上限に達しました。これ以上は送信せず、記録だけ残します。
              上限は会社設定で変えられます（公式アカウントの無料プランは月 200 通までです）。
            </p>
          )}
          {quota.state === 'warning' && (
            <p className="notice">
              残りが少なくなっています。通知する出来事を絞るか、上限を見直してください。
            </p>
          )}

          <ul className="line-members">
            {/* 停止中の人は出さない（ログインできず、通知も受け取らないため） */}
            {members
              .filter((member) => member.isActive)
              .map((member) => {
                const account = accounts.find((row) => row.memberId === member.id)
                const status = account?.status ?? 'unlinked'
                return (
                  <li key={member.id}>
                    <div className="line-member-who">
                      <strong>{nameOf.get(member.id)}</strong>
                      {account?.displayName !== null && account?.displayName !== undefined && (
                        <span className="muted">LINE: {account.displayName}</span>
                      )}
                    </div>
                    <span className={`badge line-status-${status}`}>
                      {STATUS_LABELS[status] ?? '未連携'}
                    </span>
                    {status === 'linked' || status === 'blocked' ? (
                      <UnlinkForm memberId={member.id} label="解除" />
                    ) : (
                      <span />
                    )}
                  </li>
                )
              })}
          </ul>
          <p className="hint">
            連携は本人が行います（本人の LINE で確かめる必要があるため）。未連携の人には、この画面の
            「LINE で連携する」か、リッチメニュー（トーク画面の下のボタン）から一度開くよう案内してください。どちらでもつながります。
          </p>
        </section>
      )}
    </>
  )
}
