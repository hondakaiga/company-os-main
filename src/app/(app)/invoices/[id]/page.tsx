import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { loadOrganizationProfile, pdfModelFor } from '@/modules/invoices/profile'
import {
  canDiscardInvoice,
  canEditInvoice,
  canSendInvoice,
  formatDate,
  formatJstDateTime,
  INVOICE_STATUS_LABELS,
  invoiceStatusTone,
  isStuckSending,
  isoToJstParts,
  STUCK_SENDING_MINUTES,
} from '@/modules/invoices/domain/invoice'
import { formatQuantity } from '@/modules/invoices/domain/pdf-model'
import {
  RECEIVABLE_STATE_LABELS,
  daysBetween,
  receivableState,
  receivableStateTone,
} from '@/modules/invoices/domain/receivable'
import {
  getInvoice,
  getReceivable,
  listInvoiceEmails,
  listInvoicePayments,
} from '@/modules/invoices/repository'
import { resolveMailConfig } from '@/modules/mail/resend'

import { ApproveForm, DiscardForm, RecoverForm } from './approve-form'
import { RecordPaymentForm, VoidPaymentForm } from './payment-forms'

export const metadata = { title: '請求書' }

/**
 * 承認（送信）の Server Action は、この画面のルートとして実行される。
 * 日本語フォントを埋め込んだ PDF の生成 → 保存 → メール送信までを 1 回で行うため、
 * 既定の実行時間では初回（コールド起動）に足りないことがある。
 * 足りないと途中で切られ、利用者には「押しても何も起きない」ように見える。
 */
export const maxDuration = 60

const YEN = new Intl.NumberFormat('ja-JP')

function tomorrowInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(Date.now() + 86_400_000))
}

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function InvoiceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  /** saved: sent・scheduled は送信・予約の直後。safe=1 はセーフモードで送ったとき */
  searchParams: Promise<{ saved?: string; safe?: string }>
}) {
  const [{ id }, { saved, safe }] = await Promise.all([params, searchParams])
  const context = await requireMember()
  // 会社設定で請求書を止めているときは開かない（2026-11-12）
  if (!context.settings.invoice_enabled) redirect('/settings/no-permission')

  const loaded = await getInvoice(context.organizationId, id)
  if (loaded === null) notFound()

  const { invoice, items } = loaded
  const isApprover = can(context.access, 'invoice.send')
  // 入金の記録・取り消し（invoice.payment）と送信の記録（email.view）は、送信と別に付けられる（047）
  const canRecordPayment = can(context.access, 'invoice.payment')
  const canViewEmails = can(context.access, 'email.view')

  // 入金は送信済みの請求書にしか付かない。送信前は問い合わせそのものを省く
  const tracksPayment = invoice.status === 'sent'

  const [profile, emails, receivable, payments] = await Promise.all([
    loadOrganizationProfile(context.organizationId),
    canViewEmails ? listInvoiceEmails(context.organizationId, id) : Promise.resolve([]),
    tracksPayment ? getReceivable(context.organizationId, id) : Promise.resolve(null),
    tracksPayment ? listInvoicePayments(context.organizationId, id) : Promise.resolve([]),
  ])

  const model = pdfModelFor(invoice, items, profile)
  const mailReady = resolveMailConfig(profile.settings.mail_from_address, profile.settings.mail_from_name) !== null
  const safeMode = process.env['MAIL_SAFE_MODE'] === 'true'

  const editable = canEditInvoice(invoice.status, context.access)
  const sendable = canSendInvoice(invoice.status, context.access)
  const requested = invoice.requestedSendMode === 'schedule' ? isoToJstParts(invoice.requestedSendAt) : null
  const stuck = isStuckSending(invoice.status, invoice.lastSendAttemptAt, new Date())
  const discardable = canDiscardInvoice(invoice.status, context.access, invoice.createdBy === context.userId)

  return (
    <main>
      <div className="page-head">
        <h1>
          {invoice.subject}{' '}
          <span className={`badge tone-${invoiceStatusTone(invoice.status)}`}>{INVOICE_STATUS_LABELS[invoice.status]}</span>
        </h1>
        <a href={`/invoices/${invoice.id}/pdf`} target="_blank" rel="noreferrer" className="button secondary">
          PDF を開く
        </a>
      </div>

      <p>
        <Link href="/invoices">← 請求書一覧に戻る</Link>
      </p>

      {/* 送信・予約の直後（承認の欄は消えるので、結果はここに出す） */}
      {saved === 'sent' && (
        <p className="notice success" role="status">
          {invoice.recipients.join(', ')}
          {invoice.cc.length > 0 ? `（CC: ${invoice.cc.join(', ')}）` : ''} に送信しました。
          {safe === '1' && '（セーフモードのため、実際の宛先ではなくテスト用アドレスに届いています）'}{' '}
          <Link href="/invoices">請求書一覧へ</Link>
        </p>
      )}
      {saved === 'scheduled' && (
        <p className="notice success" role="status">
          予約を承認しました。予約を取り消す場合は「修正」または「破棄」してください。{' '}
          <Link href="/invoices">請求書一覧へ</Link>
        </p>
      )}

      {saved !== undefined && saved !== 'sent' && saved !== 'scheduled' && (
        <p className="notice success" role="status">
          {saved === 'created' ? '請求書を保存しました。' : '修正を保存しました。'}
          {isApprover
            ? ' 下の PDF を確認してから「送信する」または「予約を承認」を押してください。'
            : ' 承認者（管理者）が確認して送信します。この時点ではまだ送信されていません。'}
        </p>
      )}

      {invoice.status === 'scheduled' && (
        <p className="notice">
          <strong>{formatJstDateTime(invoice.scheduledAt)}</strong> に {invoice.recipients.join(', ')} へ送信される予定です。
          取り消すには「修正」または「破棄」を行ってください。
        </p>
      )}

      {invoice.status === 'approved' && invoice.sendError !== null && (
        <p className="notice error" style={{ whiteSpace: 'pre-wrap' }}>
          送信に失敗しました（{invoice.sendAttempts} 回目）。原因を直してから「再送する」を押してください。
          {'\n'}
          {invoice.sendError}
        </p>
      )}

      {invoice.status === 'sending' && !stuck && (
        <p className="notice">送信中です。数分たってから画面を再読み込みしてください。</p>
      )}

      {stuck && (
        <div className="notice error">
          <p style={{ margin: '0 0 8px' }}>
            送信を始めてから {STUCK_SENDING_MINUTES} 分以上「送信中」のままです。途中で処理が止まった可能性があります。
            {isApprover
              ? '下のボタンを押すと、送信記録を見て「送信済み」か「未送信（再送できる状態）」に戻します。'
              : '管理者に確認を依頼してください。'}
          </p>
          {isApprover && <RecoverForm invoiceId={invoice.id} />}
        </div>
      )}

      {invoice.status === 'discarded' && (
        <p className="notice">
          破棄済みです（{formatJstDateTime(invoice.discardedAt)}
          {invoice.discardReason !== null ? `／理由: ${invoice.discardReason}` : ''}）。取引先に送ったものなので、記録として残しています。
        </p>
      )}

      {model.missingRequired.length > 0 && invoice.status !== 'sent' && invoice.status !== 'discarded' && (
        <div className="notice error">
          <p style={{ margin: 0 }}>
            <strong>インボイス制度の必須項目が足りません。</strong>このままでは適格請求書になりません。
          </p>
          <ul style={{ margin: '4px 0 0' }}>
            {model.missingRequired.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      <section className="panel">
        <h2>内容</h2>
        <dl className="kv">
          <dt>請求先</dt>
          <dd>{model.billToLines.join(' ／ ')}</dd>
          <dt>件名</dt>
          <dd>{invoice.subject}</dd>
          {invoice.invoiceNumber !== null && (
            <>
              {/* 034〜038 の間に送った請求書だけ。取引先から番号で問い合わせが来たときの照合用（039 から付けない） */}
              <dt>以前の請求書番号</dt>
              <dd>{invoice.invoiceNumber}</dd>
            </>
          )}
          <dt>請求日</dt>
          <dd>{formatDate(invoice.issueDate)}</dd>
          <dt>支払期日</dt>
          <dd>{formatDate(invoice.dueDate)}</dd>
          <dt>振込先</dt>
          <dd>
            {model.bankLines.length > 0 ? (
              model.bankLines.join(' ／ ')
            ) : (
              <span className="warning">
                未設定です。このまま送ると PDF に振込先が印字されません（
                <Link href="/settings/bank-accounts">「振込先」の画面</Link>で登録できます）。
              </span>
            )}
          </dd>
          <dt>ご請求金額（税込）</dt>
          <dd>
            <strong style={{ fontSize: '1.3rem' }}>{YEN.format(invoice.total)}円</strong>
          </dd>
          <dt>送信タイミング（作成者の希望）</dt>
          <dd>
            {invoice.requestedSendMode === 'schedule'
              ? `日時を指定して予約（${formatJstDateTime(invoice.requestedSendAt)}）`
              : '今すぐ確認して送信'}
          </dd>
          <dt>宛先</dt>
          <dd>
            {invoice.recipients.length > 0 ? invoice.recipients.join(', ') : '（未設定）'}
            {invoice.cc.length > 0 ? ` ／ CC: ${invoice.cc.join(', ')}` : ''}
          </dd>
          {invoice.sentAt !== null && (
            <>
              <dt>送信日時</dt>
              <dd>
                {formatJstDateTime(invoice.sentAt)}（{invoice.recipients.join(', ')}）
              </dd>
            </>
          )}
        </dl>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>品目</th>
                <th className="amount">数量</th>
                <th className="amount">単価</th>
                <th>税率</th>
                <th className="amount">金額</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.lineNo}>
                  <td>
                    {item.name}
                    {item.taxRate === 8 ? ' ※' : ''}
                  </td>
                  <td className="amount">{formatQuantity(item.quantity)}</td>
                  <td className="amount">{YEN.format(item.unitPrice)}円</td>
                  <td>{item.taxRate === 0 ? '対象外' : `${item.taxRate}%`}</td>
                  <td className="amount">{YEN.format(item.lineAmount)}円</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <table className="totals-preview">
          <tbody>
            {model.totalRows.map((row) => (
              <tr key={row.label} className={row.strong ? 'grand' : undefined}>
                <td>{row.label}</td>
                <td className="amount">{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {model.notes.length > 0 && <p className="muted">備考: {model.notes.join(' ／ ')}</p>}
        <p className="muted">端数処理: {invoice.taxRound === 'ceil' ? '切り上げ' : invoice.taxRound === 'floor' ? '切り捨て' : '四捨五入'}（作成時の会社設定）</p>
      </section>

      {/* 入金（022）。
          送信済みの請求書にだけ出す。まだ届いていないものに入金欄があると、
          「送ったつもり」で入金を記録してしまう。 */}
      {receivable !== null && (
        <section className="panel">
          <h2>入金</h2>

          {(() => {
            const today = todayInJst()
            const state = receivableState(receivable, today)
            const overdueDays = daysBetween(receivable.dueDate, today)

            return (
              <>
                <div className="stat-grid">
                  <div className="stat">
                    <div className="stat-label">請求額</div>
                    <div className="stat-value">{YEN.format(receivable.total)}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">入金済み</div>
                    <div className="stat-value">{YEN.format(receivable.paidTotal)}</div>
                    {receivable.paymentCount > 0 && (
                      <div className="stat-hint">{receivable.paymentCount} 回</div>
                    )}
                  </div>
                  <div className={receivable.outstanding > 0 ? 'stat emphasise' : 'stat'}>
                    <div className="stat-label">未入金額</div>
                    <div className="stat-value">{YEN.format(receivable.outstanding)}</div>
                    <div className="stat-hint">
                      <span className={`badge tone-${receivableStateTone(state)}`}>
                        {RECEIVABLE_STATE_LABELS[state]}
                      </span>
                    </div>
                  </div>
                </div>

                {state === 'overdue' && (
                  <p className="notice error" role="status">
                    支払期日（{formatDate(receivable.dueDate)}）を {overdueDays} 日過ぎています。
                  </p>
                )}

                {payments.length > 0 && (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>入金日</th>
                          <th className="amount">金額</th>
                          <th>方法</th>
                          <th>メモ</th>
                          {canRecordPayment && <th>操作</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {payments.map((payment) => (
                          <tr
                            key={payment.id}
                            className={payment.voidedAt !== null ? 'inactive' : undefined}
                          >
                            <td>{formatDate(payment.paidOn)}</td>
                            <td className="amount">{YEN.format(payment.amount)} 円</td>
                            <td>{payment.method ?? '—'}</td>
                            <td>
                              {payment.note ?? '—'}
                              {payment.voidedAt !== null && (
                                <div className="warning">
                                  取り消し済み（{payment.voidReason}）
                                </div>
                              )}
                            </td>
                            {canRecordPayment && (
                              <td className="row-actions">
                                {payment.voidedAt === null && (
                                  <VoidPaymentForm
                                    invoiceId={invoice.id}
                                    paymentId={payment.id}
                                    paidOn={payment.paidOn}
                                    amount={payment.amount}
                                  />
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {receivable.outstanding > 0 ? (
                  canRecordPayment ? (
                    <RecordPaymentForm
                      invoiceId={invoice.id}
                      outstanding={receivable.outstanding}
                      today={today}
                    />
                  ) : (
                    <p className="muted">入金の記録は、入金を記録する権限のある人が行います。</p>
                  )
                ) : (
                  <p className="muted">
                    全額の入金が記録されています。金額を直したいときは、上の履歴から取り消して記録し直してください。
                  </p>
                )}
              </>
            )
          })()}
        </section>
      )}

      {(sendable || (!isApprover && invoice.status === 'pending_approval')) && (
        <section className="panel">
          <h2>PDF の確認</h2>
          <iframe className="pdf-frame" src={`/invoices/${invoice.id}/pdf`} title={`${invoice.subject} の PDF`} />
          <p className="muted">
            取引先に届くのはこの PDF です（承認した時点の内容で確定します）。
          </p>
        </section>
      )}

      {sendable && (
        <section className="panel">
          <h2>{invoice.status === 'approved' ? '再送する' : '送信する / 予約を承認'}</h2>
          {!mailReady ? (
            <p className="notice error">
              メール送信の設定がまだのため送信できません。<Link href="/settings">会社設定</Link> → メールで「差出人アドレス」を設定し、
              環境変数 RESEND_API_KEY が入っていることを確認してください。
            </p>
          ) : (
            <>
              {safeMode && (
                <p className="notice">
                  セーフモードが有効です。送信先に関係なく、テスト用のアドレス（MAIL_SAFE_ADDRESS）にだけ届きます。
                </p>
              )}
              <ApproveForm
                invoiceId={invoice.id}
                subject={invoice.subject}
                partnerName={invoice.billTo.name}
                total={invoice.total}
                defaultRecipients={invoice.recipients}
                defaultCc={invoice.cc}
                isRetry={invoice.status === 'approved'}
                defaultMode={invoice.requestedSendMode}
                defaultDate={requested?.date ?? tomorrowInJst()}
                defaultTime={requested?.time ?? '09:00'}
                requestedLabel={invoice.requestedSendMode === 'schedule' ? formatJstDateTime(invoice.requestedSendAt) : null}
              />
            </>
          )}
        </section>
      )}

      {(editable || discardable || invoice.status === 'sent' || can(context.access, 'invoice.create')) && (
        <section className="panel">
          <h2>そのほかの操作</h2>
          <div className="button-row">
            {editable && (
              <Link href={`/invoices/${invoice.id}/edit`} className="button secondary">
                修正する
              </Link>
            )}
            {invoice.status === 'sent' && can(context.access, 'invoice.create') && (
              <Link href={`/invoices/new?from=${invoice.id}`} className="button secondary">
                訂正して再発行
              </Link>
            )}
            {can(context.access, 'invoice.create') && invoice.status !== 'discarded' && (
              <Link href={`/invoices/new?copy=${invoice.id}`} className="button secondary">
                この内容で次の月の分を作る
              </Link>
            )}
          </div>
          {invoice.status === 'sent' && (
            <p className="muted">送信済みの請求書は変更できません。誤りがあった場合は「訂正して再発行」から作り直して送ってください。</p>
          )}
          {discardable && (
            <div style={{ marginTop: 16 }}>
              <DiscardForm invoiceId={invoice.id} subject={invoice.subject} sent={invoice.sentAt !== null || invoice.invoiceNumber !== null} />
            </div>
          )}
        </section>
      )}

      {canViewEmails && emails.length > 0 && (
        <section className="panel">
          <h2>送信記録</h2>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>日時</th>
                  <th>宛先</th>
                  <th>結果</th>
                  <th>エラー</th>
                </tr>
              </thead>
              <tbody>
                {emails.map((email) => (
                  <tr key={email.id}>
                    <td>{formatJstDateTime(email.sentAt ?? email.createdAt)}</td>
                    <td>{email.to.join(', ')}</td>
                    <td>
                      <span className={`badge tone-${email.status === 'sent' ? 'green' : 'red'}`}>
                        {email.status === 'sent' ? '送信' : '失敗'}
                      </span>
                    </td>
                    <td style={{ whiteSpace: 'pre-wrap' }}>{email.error ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  )
}
