import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import { formatFileSize } from '@/modules/policies/domain/policy'
import { getCompanyPolicy, listPolicyViewers } from '@/modules/policies/repository'

import { PolicyDeleteForm, PolicyForm } from '../../policy-form'

export const metadata = { title: '社内規定を変更' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 社内規定の変更・PDF の差し替え・削除（オーナーだけ。054・ADR 0044） */
export default async function EditCompanyPolicyPage({ params }: { params: Promise<{ id: string }> }) {
  const context = await requireMember()
  if (context.role !== 'owner') redirect('/settings/policies')
  const { id } = await params
  if (!UUID.test(id)) notFound()

  const [policy, viewers, members] = await Promise.all([
    getCompanyPolicy(context.organizationId, id),
    listPolicyViewers(context.organizationId),
    listMembers(context.organizationId),
  ])
  if (policy === null) notFound()

  return (
    <main>
      <p>
        <Link href="/settings/policies">← 社内規定へ戻る</Link>
      </p>
      <h1>社内規定を変更</h1>
      <section className="panel">
        <PolicyForm
          members={members
            .filter((member) => member.isActive)
            .map((member) => ({ id: member.id, name: member.displayName ?? member.invitedEmail }))}
          initial={{
            id: policy.id,
            title: policy.title,
            description: policy.description ?? '',
            visibility: policy.visibility,
            viewerIds: viewers.get(policy.id) ?? [],
            fileLabel: `${policy.fileName}（${formatFileSize(policy.fileSize)}）`,
          }}
        />
      </section>
      <section className="panel">
        <h2>この規定を消す</h2>
        <p className="muted">一覧から消え、だれも見られなくなります。元に戻せません。</p>
        <PolicyDeleteForm policyId={policy.id} />
      </section>
    </main>
  )
}
