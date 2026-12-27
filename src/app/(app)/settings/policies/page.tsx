import Link from 'next/link'

import { requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import { formatFileSize, VISIBILITY_LABELS } from '@/modules/policies/domain/policy'
import { listCompanyPolicies, listPolicyViewers } from '@/modules/policies/repository'
import { formatJstShortMinute } from '@/modules/shared/domain/date-time'

export const metadata = { title: '社内規定' }

const SAVED: Record<string, string> = {
  created: '社内規定を登録しました。',
  updated: '社内規定を変更しました。',
  deleted: '社内規定を消しました。',
}

/**
 * 社内規定（2026-12-27 利用者の指示「社内規定や社宅規定を PDF で保管し社員等がいつでも閲覧できるようにしたい」。054・ADR 0044）。
 * 全員がこの画面を開け、自分が見られる規定だけが出る。登録・変更・削除はオーナーだけ。
 */
export default async function CompanyPoliciesPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const context = await requireMember()
  const { saved } = await searchParams
  const isOwner = context.role === 'owner'

  const [policies, viewers, members] = await Promise.all([
    listCompanyPolicies(context.organizationId),
    isOwner ? listPolicyViewers(context.organizationId) : Promise.resolve(new Map<string, string[]>()),
    isOwner ? listMembers(context.organizationId) : Promise.resolve([]),
  ])
  const nameOf = new Map(members.map((member) => [member.id, member.displayName ?? member.invitedEmail]))

  return (
    <main>
      <div className="page-head">
        <h1>社内規定</h1>
        {isOwner && (
          <Link href="/settings/policies/new" className="button">
            規定を登録する
          </Link>
        )}
      </div>
      <p className="muted">
        会社の規定（就業規則・社宅規定など）をいつでも見られます。「開く」で PDF が開きます。
        {isOwner && ' 登録・変更・削除はオーナーだけができます。規定ごとに、全員に見せるか、選んだ人だけに見せるかを決められます。'}
      </p>

      {saved !== undefined && SAVED[saved] !== undefined && (
        <p className="notice success" role="status">
          {SAVED[saved]}
        </p>
      )}

      {policies.length === 0 ? (
        <section className="panel">
          <p className="muted">{isOwner ? 'まだ規定は登録されていません。「規定を登録する」から PDF を登録してください。' : '見られる規定はまだありません。'}</p>
        </section>
      ) : (
        <ul className="policy-list">
          {policies.map((policy) => {
            const selected = viewers.get(policy.id) ?? []
            return (
              <li key={policy.id} className="policy-item">
                <div className="policy-item-main">
                  <span className="policy-item-title">{policy.title}</span>
                  {policy.description !== null && <span className="muted">{policy.description}</span>}
                  <span className="hint">
                    {formatJstShortMinute(policy.fileUpdatedAt)} 更新・{formatFileSize(policy.fileSize)}
                    {isOwner &&
                      `・見られる人: ${
                        policy.visibility === 'all'
                          ? VISIBILITY_LABELS.all
                          : `${selected.length} 人（${selected.map((id) => nameOf.get(id) ?? '（不明）').join('、')}）`
                      }`}
                  </span>
                </div>
                <div className="policy-item-actions">
                  <a href={`/api/policies/${policy.id}/file`} target="_blank" rel="noopener noreferrer" className="button">
                    開く
                  </a>
                  <a href={`/api/policies/${policy.id}/file?download=1`} className="button secondary">
                    保存
                  </a>
                  {isOwner && (
                    <Link href={`/settings/policies/${policy.id}/edit`} className="button secondary">
                      変更
                    </Link>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
