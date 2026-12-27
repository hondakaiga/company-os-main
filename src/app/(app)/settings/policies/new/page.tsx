import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'

import { PolicyForm } from '../policy-form'

export const metadata = { title: '社内規定を登録' }

/** 社内規定の登録（オーナーだけ。054・ADR 0044） */
export default async function NewCompanyPolicyPage() {
  const context = await requireMember()
  if (context.role !== 'owner') redirect('/settings/policies')
  const members = (await listMembers(context.organizationId)).filter((member) => member.isActive)

  return (
    <main>
      <p>
        <Link href="/settings/policies">← 社内規定へ戻る</Link>
      </p>
      <h1>社内規定を登録</h1>
      <section className="panel">
        <PolicyForm
          members={members.map((member) => ({ id: member.id, name: member.displayName ?? member.invitedEmail }))}
          initial={null}
        />
      </section>
    </main>
  )
}
