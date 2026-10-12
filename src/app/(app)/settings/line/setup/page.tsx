/**
 * LINE でのログインの導入設定（オーナーのみ・導入時に一度だけ使う）。
 *
 * 【なぜ別ページか】
 *   普段の「LINE 連携」の画面に導入時の手順が出ていると、利用者には不要な情報で画面が埋まる
 *   （利用者の指示、2026-10-12）。手順は導入の説明（docs/deployment.md 7-5）に書き、
 *   ボタン操作（LIFF アプリの作成・接続の確認）が要るところだけをこのページに残す。
 *   メニューからはリンクしない。導入の説明から URL で開く: /settings/line/setup
 */

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { lineLoginEnvStatus } from '@/modules/line/login-provider'

import { CheckLineLoginForm, CreateLiffForm } from '../link-forms'

export const metadata = { title: 'LINE ログインの導入設定 | Company OS' }

export default async function LineSetupPage() {
  const context = await requireMember()
  if (!can(context.role, 'organization.manage')) redirect('/settings/no-permission')

  const requestHeaders = await headers()
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? ''
  const proto = requestHeaders.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https')
  const origin = `${proto}://${host}`
  const env = lineLoginEnvStatus()
  const liffId = context.settings.line_liff_id
  const liffBase = liffId === '' ? null : `https://liff.line.me/${liffId}`

  return (
    <main>
      <h1>LINE ログインの導入設定</h1>
    <section className="panel">
      <h2>手順</h2>
      <p className="muted">
        通知の連携を済ませた人が、LINE でログインできるようにします。上から順に済ませてください。
        手順の詳細は導入の説明（deployment.md 7-5）にあります。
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
    </main>
  )
}
