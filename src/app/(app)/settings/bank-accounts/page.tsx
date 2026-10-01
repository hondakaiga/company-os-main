import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listBankAccounts } from '@/modules/bank-accounts/repository'

import { BankAccountList, NewBankAccountForm } from './bank-account-list'

export const metadata = { title: '振込先 | Company OS' }

export default async function BankAccountsPage() {
  const context = await requireMember()
  if (!can(context.role, 'master.manage')) redirect('/settings/no-permission')

  const accounts = await listBankAccounts(context.organizationId)

  return (
    <main>
      <h1>振込先</h1>

      <p className="muted">
        請求書 PDF の下部に印字される振込先です。複数登録でき、請求書を作るときに選べます。
        選ばなかった場合は「既定」の口座が使われます。
      </p>

      <p className="muted">
        請求書には発行した時点の振込先がそのまま残ります。ここで口座を直したり削除しても、
        すでに発行した請求書の振込先は変わりません。
      </p>

      <section className="panel">
        <h2>振込先を追加する</h2>
        <NewBankAccountForm />
      </section>

      <section className="stack">
        <h2>登録済みの振込先（{accounts.length} 件）</h2>
        <BankAccountList accounts={accounts} />
      </section>
    </main>
  )
}
