import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { getInvoice } from '@/modules/invoices/repository'

import { InvoiceForm } from '../invoice-form'
import {
  loadBankAccountOptions,
  loadNewPartnerChoices,
  loadPartnerOptions,
  todayInJst,
} from '../load-form-data'

export const metadata = { title: '請求書の作成 | Company OS' }

/**
 * 請求書の作成。
 *
 * ?from=<請求書ID> を付けると、その請求書の内容を写して新しい番号で作る
 * （送信済みの請求書の訂正は、新しい番号で再発行する：要件 6-1 絶対要件 3）。
 */
export default async function NewInvoicePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>
}) {
  const { from } = await searchParams
  const context = await requireMember()
  if (!can(context.role, 'invoice.create')) redirect('/invoices')

  const [partners, bankAccounts, newPartnerChoices, source] = await Promise.all([
    loadPartnerOptions(context.organizationId),
    loadBankAccountOptions(context.organizationId),
    loadNewPartnerChoices(context.organizationId, context.settings.file_categories),
    from !== undefined ? getInvoice(context.organizationId, from) : Promise.resolve(null),
  ])

  return (
    <main>
      <div className="page-head">
        <h1>{source !== null ? `${source.invoice.invoiceNumber} を元に再発行` : '請求書を作成'}</h1>
      </div>
      <p>
        <Link href="/invoices">← 請求書一覧に戻る</Link>
      </p>

      {source !== null && (
        <p className="notice">
          {source.invoice.invoiceNumber} の内容を写しました。保存すると<strong>新しい番号</strong>の請求書になります。
          元の請求書は変更されません。
        </p>
      )}

      <InvoiceForm
        partners={partners}
        bankAccounts={bankAccounts}
        taxRound={context.settings.tax_round}
        newPartnerChoices={newPartnerChoices}
        today={todayInJst()}
        defaults={{
          sendMode: 'now',
          sendAt: null,
          invoiceId: null,
          invoiceNumber: null,
          partnerId: source?.invoice.partnerId ?? null,
          // 再発行では元の請求書と同じ口座を初期値にする（振込先が変わると入金の照合が崩れる）
          bankAccountId: source?.invoice.bankAccountId ?? null,
          bankLabel: null,
          // GAS 版と同じく空欄で開く（空欄なら保存した日が請求日になる）
          issueDate: '',
          dueDate: null,
          subject: source !== null ? `【訂正】${source.invoice.subject}` : '',
          note: source?.invoice.note ?? null,
          items:
            source?.items.map((item) => ({
              name: item.name,
              quantity: String(item.quantity),
              unitPrice: String(item.unitPrice),
              taxRate: String(item.taxRate),
            })) ?? [],
        }}
      />
    </main>
  )
}
