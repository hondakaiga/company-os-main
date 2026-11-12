import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { getFile } from '@/modules/files/repository'
import { formatDate, formatJstDateTime } from '@/modules/invoices/domain/invoice'
import { listPartners } from '@/modules/partners/repository'
import {
  canDismiss,
  dueState,
  RECEIVED_STATUS_LABELS,
  receivedStatusTone,
  SOURCE_LABELS,
} from '@/modules/received-invoices/domain/received-invoice'
import { getReceivedInvoice } from '@/modules/received-invoices/repository'

import { DismissForm, EditForm, NoteForm, PaidForm, RestoreForm, UnconfirmForm } from './forms'

export const metadata = { title: '受領請求書' }

const YEN = new Intl.NumberFormat('ja-JP')

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function ReceivedInvoiceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ saved?: string }>
}) {
  const [{ id }, { saved }] = await Promise.all([params, searchParams])
  const context = await requireMember()
  // 会社設定で請求書を止めているときは開かない（2026-11-12）
  if (!context.settings.invoice_enabled) redirect('/settings/no-permission')

  const row = await getReceivedInvoice(context.organizationId, id)
  if (row === null) notFound()

  const canManage = can(context.access, 'received_invoice.manage')
  const dismissed = row.dismissedAt !== null
  // 対象外にしたものは内容を編集させない（戻してから直す）
  const editable = canManage && row.status === 'unconfirmed' && !dismissed
  const [file, partners] = await Promise.all([
    row.fileId !== null ? getFile(context.organizationId, row.fileId) : Promise.resolve(null),
    editable ? listPartners(context.organizationId) : Promise.resolve([]),
  ])

  const today = todayInJst()
  const due = dueState(row.status, row.dueDate, today)
  const fileUrl = row.fileId !== null ? `/api/files/${row.fileId}/content` : null
  const isPdf = file?.mime_type === 'application/pdf'
  const lowConfidence = row.status === 'unconfirmed' && row.aiConfidence !== null && row.aiConfidence < 0.85

  return (
    <main>
      <div className="page-head">
        <h1>
          受領請求書{' '}
          {dismissed ? (
            <span className="badge">対象外</span>
          ) : (
            <span className={`badge tone-${receivedStatusTone(row.status)}`}>{RECEIVED_STATUS_LABELS[row.status]}</span>
          )}
        </h1>
        {fileUrl !== null && (
          <a href={fileUrl} target="_blank" rel="noreferrer" className="button secondary">
            原本を開く
          </a>
        )}
      </div>

      <p>
        <Link href="/received-invoices">← 受領請求書の一覧に戻る</Link>
      </p>

      {saved === 'confirmed' && (
        <p className="notice success" role="status">
          確認済にしました（{row.amount === null ? '' : `${new Intl.NumberFormat('ja-JP').format(row.amount)} 円・`}支払期日{' '}
          {row.dueDate ?? '—'}）。支払ったら「支払済にする」を押してください。{' '}
          <Link href="/received-invoices?tab=unconfirmed">ほかの未確認へ</Link>
        </p>
      )}
      {saved === 'paid' && (
        <p className="notice success" role="status">
          支払済にしました（支払日 {row.paidOn ?? '—'}）。 <Link href="/received-invoices?tab=open">ほかの未払いへ</Link>
        </p>
      )}

      {saved === 'uploaded' && (
        <p className="notice success" role="status">
          登録しました（未確認）。
          {canManage ? '原本と見比べて内容を直し、「確認済にする」を押してください。' : '管理者が内容を確認します。'}
        </p>
      )}

      {dismissed && (
        <div className="notice">
          <p style={{ margin: 0 }}>
            <strong>対象外にしています</strong>
            {row.dismissReason !== null ? `（理由: ${row.dismissReason}）` : ''}。
            一覧には出ませんが、記録は残っています。請求書だった場合は下の「対象外から戻す」を押してください。
          </p>
        </div>
      )}

      {row.intakeIssue !== null && !dismissed && <p className="notice error">{row.intakeIssue}</p>}
      {due === 'overdue' && <p className="notice error">支払期日（{formatDate(row.dueDate!)}）を過ぎています。</p>}
      {due === 'due_soon' && <p className="notice">支払期日（{formatDate(row.dueDate!)}）が近づいています。</p>}
      {lowConfidence && (
        <p className="notice">AI の読み取りの確信度が低い請求書です。特に金額と支払期日を原本で確かめてください。</p>
      )}

      <section className="panel">
        <h2>受け取った記録</h2>
        <dl className="kv">
          <dt>受領日時</dt>
          <dd>{formatJstDateTime(row.receivedAt)}</dd>
          <dt>経路</dt>
          <dd>{SOURCE_LABELS[row.source] ?? row.source}</dd>
          {row.senderEmail !== null && (
            <>
              <dt>送信元</dt>
              <dd>{row.senderEmail}</dd>
            </>
          )}
          {row.subject !== null && (
            <>
              <dt>メールの件名</dt>
              <dd>{row.subject}</dd>
            </>
          )}
          {row.aiConfidence !== null && (
            <>
              <dt>AI の確信度</dt>
              <dd>{Math.round(row.aiConfidence * 100)}%（参考値。確定値ではありません）</dd>
            </>
          )}
          {row.confirmedAt !== null && (
            <>
              <dt>確認日時</dt>
              <dd>{formatJstDateTime(row.confirmedAt)}</dd>
            </>
          )}
          {row.paidOn !== null && (
            <>
              <dt>支払日</dt>
              <dd>
                {formatDate(row.paidOn)}
                {row.paymentMethod !== null ? `（${row.paymentMethod}）` : ''}
              </dd>
            </>
          )}
        </dl>
      </section>

      {fileUrl !== null && (
        <section className="panel">
          <h2>原本</h2>
          {isPdf ? (
            <iframe className="pdf-frame" src={fileUrl} title="受領請求書の原本" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- 権限確認を通した原本をそのまま表示する
            <img src={fileUrl} alt="受領請求書の原本" style={{ maxWidth: '100%', border: '1px solid var(--border)' }} />
          )}
        </section>
      )}

      <section className="panel">
        <h2>内容</h2>
        {editable ? (
          <EditForm
            values={{
              id: row.id,
              partnerId: row.partnerId,
              issuerName: row.issuerName,
              invoiceNumber: row.invoiceNumber,
              amount: row.amount,
              issueDate: row.issueDate,
              dueDate: row.dueDate,
              note: row.note,
            }}
            partners={partners.map((p) => ({ id: p.id, name: p.name }))}
          />
        ) : (
          <>
            <dl className="kv">
              <dt>取引先</dt>
              <dd>{row.partnerName ?? row.issuerName ?? '（未入力）'}</dd>
              <dt>請求書番号</dt>
              <dd>{row.invoiceNumber ?? '—'}</dd>
              <dt>金額（税込）</dt>
              <dd>
                <strong style={{ fontSize: '1.3rem' }}>{row.amount === null ? '—' : `${YEN.format(row.amount)}円`}</strong>
              </dd>
              <dt>請求日</dt>
              <dd>{row.issueDate === null ? '—' : formatDate(row.issueDate)}</dd>
              <dt>支払期日</dt>
              <dd>{row.dueDate === null ? '—' : formatDate(row.dueDate)}</dd>
              {!canManage && (
                <>
                  <dt>備考</dt>
                  <dd>{row.note ?? '—'}</dd>
                </>
              )}
            </dl>
            {canManage && <NoteForm id={row.id} note={row.note} />}
          </>
        )}
      </section>

      {canManage && row.status === 'confirmed' && (
        <section className="panel">
          <h2>支払</h2>
          <PaidForm id={row.id} defaultDate={today} />
          <div style={{ marginTop: 16 }}>
            <UnconfirmForm id={row.id} />
          </div>
        </section>
      )}

      {canManage && (dismissed || canDismiss(row.status, row.dismissedAt)) && (
        <section className="panel">
          <h2>{dismissed ? '対象外から戻す' : '請求書ではない場合'}</h2>
          {dismissed ? (
            <RestoreForm id={row.id} />
          ) : (
            <>
              <p className="muted">
                転送されたメールは、請求書でないものも 1 件として登録されます（請求書を取りこぼさないためです）。
                これが請求書でなければ、理由を書いて一覧から外せます。行は消えないので、あとで戻せます。
              </p>
              <DismissForm id={row.id} />
            </>
          )}
        </section>
      )}
    </main>
  )
}
