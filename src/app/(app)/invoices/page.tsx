import Link from 'next/link'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  formatDate,
  formatJstDateTime,
  INVOICE_STATUS_LABELS,
  invoiceStatusTone,
  type InvoiceStatus,
} from '@/modules/invoices/domain/invoice'
import { listInvoices } from '@/modules/invoices/repository'
import {
  monthRange,
  nextYearMonth,
  parseYearMonth,
  todayInJst,
  yearMonthOfDate,
} from '@/modules/shared/domain/month'
import { numberOrDraft } from '@/modules/shared/domain/document-number'

export const metadata = { title: '請求書 | Company OS' }

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * byMonth: 済んだものを並べるタブは請求日の月ごとに出す（使うほど長くなるため）。
 * 要対応・予約済みは対応が要るので、月に関わらず全部出す。
 */
const TABS: Array<{
  key: string
  label: string
  statuses: InvoiceStatus[] | undefined
  byMonth?: boolean
}> = [
  { key: 'todo', label: '要対応', statuses: ['pending_approval', 'approved', 'sending'] },
  { key: 'scheduled', label: '予約済み', statuses: ['scheduled'] },
  { key: 'sent', label: '送信済み', statuses: ['sent'], byMonth: true },
  { key: 'all', label: 'すべて', statuses: undefined, byMonth: true },
]

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; month?: string; deleted?: string }>
}) {
  const { tab, month, deleted } = await searchParams
  const context = await requireMember()

  const active = TABS.find((item) => item.key === tab) ?? TABS[0]!
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const range = monthRange(selected)

  const invoices = await listInvoices(context.organizationId, {
    ...(active.statuses !== undefined ? { statuses: active.statuses } : {}),
    ...(active.byMonth === true ? { issueFrom: range.from, issueTo: range.to, limit: 2000 } : {}),
  })

  const canCreate = can(context.role, 'invoice.create')
  const isApprover = can(context.role, 'invoice.send')

  return (
    <main>
      <div className="page-head">
        <h1>請求書</h1>
        {canCreate && (
          <Link href="/invoices/new" className="button">
            請求書を作成
          </Link>
        )}
      </div>

      {deleted === '1' && (
        <p className="notice success" role="status">
          作りかけの請求書を削除しました（番号は使っていないので、欠番にはなりません）。
        </p>
      )}

      <p className="muted">
        作成しただけでは送信されません。{isApprover ? 'あなた' : '承認者（管理者）'}が PDF を確認して
        「送信する」または「予約を承認」を押したときに、はじめて取引先へ送られます。
      </p>

      <nav className="button-row filter-row" aria-label="絞り込み">
        {TABS.map((item) => (
          <Link
            key={item.key}
            href={`/invoices?tab=${item.key}`}
            className={item.key === active.key ? 'button' : 'button secondary'}
            aria-current={item.key === active.key ? 'page' : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {active.byMonth === true && (
        <MonthSwitch
          selected={selected}
          // 請求日を来月にして先に作ることがあるので、来月までは進める
          latest={nextYearMonth(thisMonth)}
          hrefFor={(yearMonth) => `/invoices?tab=${active.key}&month=${yearMonth}`}
        />
      )}

      <section className="panel">
        <h2>
          {active.label}（{invoices.length} 件）
        </h2>
        {active.byMonth === true && (
          <p className="muted">
            請求日が {selected.year}年{selected.month}月 の請求書です。
          </p>
        )}

        {invoices.length === 0 ? (
          <p className="muted">該当する請求書はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>請求書番号</th>
                  <th>請求先</th>
                  <th>件名</th>
                  <th>請求日</th>
                  <th>支払期日</th>
                  <th className="amount">金額（税込）</th>
                  <th>状態</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((invoice) => (
                  <tr key={invoice.id} className={invoice.status === 'discarded' ? 'inactive' : undefined}>
                    <td>
                      <Link href={`/invoices/${invoice.id}`}>{numberOrDraft(invoice.invoiceNumber)}</Link>
                    </td>
                    <td>{invoice.billTo.name}</td>
                    <td>{invoice.subject}</td>
                    <td>{formatDate(invoice.issueDate)}</td>
                    <td>{formatDate(invoice.dueDate)}</td>
                    <td className="amount">{YEN.format(invoice.total)}円</td>
                    <td>
                      <span className={`badge tone-${invoiceStatusTone(invoice.status)}`}>
                        {INVOICE_STATUS_LABELS[invoice.status]}
                      </span>
                      {invoice.status === 'scheduled' && (
                        <div className="muted">{formatJstDateTime(invoice.scheduledAt)}</div>
                      )}
                      {invoice.sendError !== null && invoice.status === 'approved' && (
                        <div className="warning">送信に失敗しています</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  )
}
