import Link from 'next/link'
import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { getInvoice, listLatestInvoicesByPartner, type Invoice, type InvoiceItem } from '@/modules/invoices/repository'
import { numberOrDraft } from '@/modules/shared/domain/document-number'
import { shiftMonthsInText } from '@/modules/shared/domain/month-text'

import { InvoiceForm, type PreviousInvoice } from '../invoice-form'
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
 *
 * ?copy=<請求書ID> を付けると、その請求書を「次の月の分」として写して作る（件名などの「9月分」は「10月分」へ）。
 * どちらも付けないときは、取引先を選ぶと、その取引先の前回の請求書を次の月の分として入れる
 * （2026-10-25 利用者の指示「二回目以降は前月を自動入力して、そこから手動編集」）。
 */

/** 前回の請求書を「次の月の分」として写す。数量・単価・税率はそのまま、月の言葉だけ進める。 */
function asNextMonth(invoice: Invoice, items: readonly InvoiceItem[]): PreviousInvoice {
  return {
    label: `${numberOrDraft(invoice.invoiceNumber)}・${invoice.subject}`,
    subject: shiftMonthsInText(invoice.subject),
    note: invoice.note,
    bankAccountId: invoice.bankAccountId,
    items: items.map((item) => ({
      name: shiftMonthsInText(item.name),
      quantity: String(item.quantity),
      unitPrice: String(item.unitPrice),
      taxRate: String(item.taxRate),
    })),
  }
}
export default async function NewInvoicePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; copy?: string }>
}) {
  const { from, copy } = await searchParams
  const context = await requireMember()
  if (!can(context.role, 'invoice.create')) redirect('/invoices')

  const [partners, bankAccounts, newPartnerChoices, source, copied, latest] = await Promise.all([
    loadPartnerOptions(context.organizationId),
    loadBankAccountOptions(context.organizationId),
    loadNewPartnerChoices(context.organizationId, context.settings.file_categories),
    from !== undefined ? getInvoice(context.organizationId, from) : Promise.resolve(null),
    from === undefined && copy !== undefined ? getInvoice(context.organizationId, copy) : Promise.resolve(null),
    from === undefined ? listLatestInvoicesByPartner(context.organizationId) : Promise.resolve(new Map()),
  ])

  const previousByPartner: Record<string, PreviousInvoice> = {}
  for (const [partnerId, { invoice, items }] of latest) {
    previousByPartner[partnerId] = asNextMonth(invoice, items)
  }
  const start = copied !== null ? asNextMonth(copied.invoice, copied.items) : null

  return (
    <main>
      <div className="page-head">
        <h1>{source !== null ? `${numberOrDraft(source.invoice.invoiceNumber)} を元に再発行` : '請求書を作成'}</h1>
      </div>
      <p>
        <Link href="/invoices">← 請求書一覧に戻る</Link>
      </p>

      {source !== null && (
        <p className="notice">
          {numberOrDraft(source.invoice.invoiceNumber)} の内容を写しました。保存すると<strong>新しい番号</strong>の請求書になります。
          元の請求書は変更されません。
        </p>
      )}

      <InvoiceForm
        partners={partners}
        bankAccounts={bankAccounts}
        taxRound={context.settings.tax_round}
        newPartnerChoices={newPartnerChoices}
        today={todayInJst()}
        {...(source === null ? { previousByPartner, appliedLabel: start?.label ?? null } : {})}
        defaults={{
          sendMode: 'now',
          sendAt: null,
          invoiceId: null,
          invoiceNumber: null,
          partnerId: source?.invoice.partnerId ?? copied?.invoice.partnerId ?? null,
          // 再発行では元の請求書と同じ口座を初期値にする（振込先が変わると入金の照合が崩れる）
          bankAccountId: source?.invoice.bankAccountId ?? start?.bankAccountId ?? null,
          bankLabel: null,
          // GAS 版と同じく空欄で開く（空欄なら保存した日が請求日になる）
          issueDate: '',
          dueDate: null,
          subject: source !== null ? `【訂正】${source.invoice.subject}` : (start?.subject ?? ''),
          note: source?.invoice.note ?? start?.note ?? null,
          items:
            source?.items.map((item) => ({
              name: item.name,
              quantity: String(item.quantity),
              unitPrice: String(item.unitPrice),
              taxRate: String(item.taxRate),
            })) ??
            start?.items ??
            [],
        }}
      />
    </main>
  )
}
