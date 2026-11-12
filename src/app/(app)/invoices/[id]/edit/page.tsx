import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { canEditInvoice, isoToJstParts } from '@/modules/invoices/domain/invoice'
import { getInvoice } from '@/modules/invoices/repository'

import { InvoiceForm } from '../../invoice-form'
import {
  loadBankAccountOptions,
  loadNewPartnerChoices,
  loadPartnerOptions,
  todayInJst,
} from '../../load-form-data'

export const metadata = { title: '請求書の修正' }

export default async function EditInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const context = await requireMember()
  // 会社設定で請求書を止めているときは開かない（2026-11-12）
  if (!context.settings.invoice_enabled) redirect('/settings/no-permission')

  const loaded = await getInvoice(context.organizationId, id)
  if (loaded === null) notFound()

  const { invoice, items } = loaded
  if (!canEditInvoice(invoice.status, context.access)) redirect(`/invoices/${id}`)

  const [partners, bankAccounts, newPartnerChoices] = await Promise.all([
    loadPartnerOptions(context.organizationId),
    loadBankAccountOptions(context.organizationId),
    loadNewPartnerChoices(context.organizationId, context.settings.file_categories),
  ])
  const requestedAt = isoToJstParts(invoice.requestedSendAt)

  return (
    <main>
      <div className="page-head">
        <h1>「{invoice.subject}」を修正</h1>
      </div>
      <p>
        <Link href={`/invoices/${id}`}>← 請求書に戻る</Link>
      </p>

      {invoice.status !== 'pending_approval' && (
        <p className="notice">
          この請求書は承認済み{invoice.status === 'scheduled' ? '（予約済み）' : ''}です。
          修正を保存すると<strong>承認{invoice.status === 'scheduled' ? 'と予約' : ''}が取り消され</strong>、
          もう一度 PDF を確認して送信・予約し直す必要があります。
        </p>
      )}

      <InvoiceForm
        partners={partners}
        bankAccounts={bankAccounts}
        taxRound={context.settings.tax_round}
        newPartnerChoices={newPartnerChoices}
        today={todayInJst()}
        defaults={{
          sendMode: invoice.requestedSendMode,
          sendAt: requestedAt !== null ? `${requestedAt.date}T${requestedAt.time}` : null,
          invoiceId: invoice.id,
          partnerId: invoice.partnerId,
          bankAccountId: invoice.bankAccountId,
          bankLabel: invoice.bank?.label ?? null,
          issueDate: invoice.issueDate,
          dueDate: invoice.dueDate,
          subject: invoice.subject,
          note: invoice.note,
          items: items.map((item) => ({
            name: item.name,
            quantity: String(item.quantity),
            unitPrice: String(item.unitPrice),
            taxRate: String(item.taxRate),
          })),
        }}
      />
    </main>
  )
}
