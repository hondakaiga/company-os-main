import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import {
  listSubmissionExceptionRange,
  listSubmissionSettings,
} from '@/modules/performance/repository'

import { ExceptionPanel } from './exception-panel'
import { SettingRows, UnsetNotice } from './setting-rows'

/** JST の今日。ドメイン層は現在時刻を持てないため、ここで求めて渡す。 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/**
 * 個別設定の一覧に出す期間。
 *
 * 全期間を出すと、過ぎた日の設定が延々と積もって一覧が読めなくなる。
 * 先月の頭から来月の末までに限ると、
 * 「これから休む日（事前）」と「直近で直した日（事後）」の両方が入る。
 */
function exceptionRange(today: string): { from: string; to: string } {
  const [year, month] = today.split('-').map(Number)
  const base = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, 1))
  const from = new Date(base)
  from.setUTCMonth(from.getUTCMonth() - 1)
  const to = new Date(base)
  to.setUTCMonth(to.getUTCMonth() + 2)
  to.setUTCDate(0) // 翌月の末日

  const format = (value: Date): string => value.toISOString().slice(0, 10)
  return { from: format(from), to: format(to) }
}

export const metadata = { title: '提出設定 | Company OS' }

/**
 * 実績の提出設定。
 *
 * 【なぜ organization_members に列を足さないのか】
 *   提出対象かどうかを判断するのは、現場を把握している管理者（admin）である。
 *   しかし organization_members の更新は RLS で owner 限定になっている
 *   （メンバーの追加・ロール変更・停止という組織の根幹を守るための設計）。
 *   運用レベルの機能のためにその境界に例外を作るべきではないので、
 *   専用のテーブル（performance_submission_settings）に分けている。
 *
 * 【未設定のメンバーを必ず見せる】
 *   設定が無い人を提出対象にすると、経理担当や閲覧専用の人まで
 *   毎日「未提出」として並び、提出状況の画面が使えなくなる。
 *   逆に黙って対象外にすると、新しく入った人の実績が抜けたまま誰も気づかない。
 *   対象外として扱いつつ、この画面と提出状況の画面に「未設定 N 名」を出す。
 */
export default async function SubmissionSettingsPage() {
  const context = await requireMember()

  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'performance.manage')) redirect('/settings/no-permission')

  const today = todayInJst()

  const [members, settings, exceptions] = await Promise.all([
    listMembers(context.organizationId),
    listSubmissionSettings(context.organizationId),
    listSubmissionExceptionRange(context.organizationId, exceptionRange(today)),
  ])

  // 停止したメンバーは提出対象になりえないため、設定の対象からも外す
  const activeMembers = members.filter((member) => member.isActive)
  const bySetting = new Map(settings.map((setting) => [setting.memberId, setting]))

  // 今月に入っている出勤予定の日数。シフト制の人の「入れ忘れ」を見つけるために出す
  const monthPrefix = today.slice(0, 7)
  const scheduledByMember = new Map<string, number>()
  for (const item of exceptions) {
    if (!item.isRequired) continue
    if (!item.workDate.startsWith(monthPrefix)) continue
    scheduledByMember.set(item.memberId, (scheduledByMember.get(item.memberId) ?? 0) + 1)
  }

  const rows = activeMembers.map((member) => ({
    memberId: member.id,
    displayName: member.displayName ?? member.invitedEmail,
    role: member.role,
    setting: bySetting.get(member.id) ?? null,
    scheduledDays: scheduledByMember.get(member.id) ?? 0,
  }))

  const unset = rows.filter((row) => row.setting === null)

  // 停止したメンバーの個別設定が残っていても名前を出せるよう、全メンバーから引く
  const nameOf = (memberId: string): string => {
    const member = members.find((item) => item.id === memberId)
    return member?.displayName ?? member?.invitedEmail ?? '（不明）'
  }

  return (
    <main>
      <h1>提出設定</h1>

      <p className="muted">
        実績の提出が必要なメンバーと曜日を決めます。
        ここで対象から外した人は、提出状況に「未提出」として表示されません。
      </p>

      <p className="muted">
        決め方は 2 つあります。出勤曜日が決まっている人は<strong>曜日で決める</strong>、
        シフトが週ごとに変わる人は<strong>出勤予定で決める</strong>を選んでください。
        出勤予定はカレンダーから月ごとにまとめて入れられ、本人も入力できます。
      </p>

      <UnsetNotice unset={unset.map((row) => ({ memberId: row.memberId, displayName: row.displayName }))} />

      <section className="panel">
        <h2>メンバーごとの設定（{rows.length} 名）</h2>
        <SettingRows rows={rows} />
      </section>

      {/*
        曜日では決められない人のための欄。
        シフトが不定の人は、曜日の設定だけだと休みの日がすべて未提出になる。
      */}
      <section className="panel">
        <h2>日を指定した個別設定</h2>
        <p className="muted">
          1 日だけ直したいときに使います。「この人の この日」を対象／対象外にでき、
          曜日の設定より優先されます。
          1 か月ぶんをまとめて入れるときは
          <Link href="/performance/schedule">出勤予定</Link>の画面を使ってください。
        </p>
        <ExceptionPanel
          members={rows.map((row) => ({
            memberId: row.memberId,
            displayName: row.displayName,
          }))}
          rows={exceptions.map((exception) => ({
            memberId: exception.memberId,
            displayName: nameOf(exception.memberId),
            workDate: exception.workDate,
            isRequired: exception.isRequired,
            note: exception.note,
          }))}
          today={today}
        />
      </section>

      <p className="muted">
        停止したメンバーはこの一覧に出ません。過去の実績は集計に残りますが、提出対象からは自動で外れます。
      </p>
    </main>
  )
}
