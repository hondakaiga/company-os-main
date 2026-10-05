import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { listSubmissionSettings } from '@/modules/performance/repository'

import { SettingRows, UnsetNotice } from './setting-rows'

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

  const [members, settings] = await Promise.all([
    listMembers(context.organizationId),
    listSubmissionSettings(context.organizationId),
  ])

  // 停止したメンバーは提出対象になりえないため、設定の対象からも外す
  const activeMembers = members.filter((member) => member.isActive)
  const bySetting = new Map(settings.map((setting) => [setting.memberId, setting]))

  const rows = activeMembers.map((member) => ({
    memberId: member.id,
    displayName: member.displayName ?? member.invitedEmail,
    role: member.role,
    setting: bySetting.get(member.id) ?? null,
  }))

  const unset = rows.filter((row) => row.setting === null)

  return (
    <main>
      <h1>提出設定</h1>

      <p className="muted">
        実績の提出が必要なメンバーと曜日を決めます。
        ここで対象から外した人は、提出状況に「未提出」として表示されません。
      </p>

      <p className="muted">
        休みの日も「稼働なし」で提出してもらう運用が基本です。
        人によって出勤曜日が決まっている場合は、その曜日だけを対象にしてください。
      </p>

      <UnsetNotice unset={unset.map((row) => ({ memberId: row.memberId, displayName: row.displayName }))} />

      <section className="panel">
        <h2>メンバーごとの設定（{rows.length} 名）</h2>
        <SettingRows rows={rows} />
      </section>

      <p className="muted">
        停止したメンバーはこの一覧に出ません。過去の実績は集計に残りますが、提出対象からは自動で外れます。
      </p>
    </main>
  )
}
