/**
 * 明細の詳細。
 *
 * 【PDF を先に見せる】
 *   本人に届くのはこの PDF である。送る前に同じものを見られるようにする。
 */

import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { resolveMailConfig } from '@/modules/mail/resend'
import {
  ATTENDANCE_FIELDS,
  DEDUCTION_LABELS,
  EARNING_LABELS,
  NET_LABELS,
  formatAttendanceValue,
  PAYSLIP_TITLES,
  canCorrectPayslip,
  canDiscardPayslip,
  canEditPayslip,
  canSendPayslip,
  formatPayDate,
  formatSentDate,
  isEmploymentKind,
  payslipBadge,
  payslipLabel,
} from '@/modules/payslips/domain/payslip'
import { loadOrganizationProfile } from '@/modules/payslips/profile'
import { getPayslip } from '@/modules/payslips/repository'

import { CorrectPayslipForm, DiscardPayslipForm, SendPayslipForm } from './send-forms'

export const metadata = { title: '明細' }

/** PDF の生成とメール送信を 1 回で行うため、既定より長く取る。 */
export const maxDuration = 60

const YEN = new Intl.NumberFormat('ja-JP')

export default async function PayslipDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ saved?: string; correction?: string }>
}) {
  const [{ id }, { saved, correction }] = await Promise.all([params, searchParams])
  const context = await requireMember()

  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')

  const loaded = await getPayslip(context.organizationId, id)
  if (loaded === null) notFound()

  const { payslip, items } = loaded
  const canManage = can(context.access, 'payslip.manage')

  const profile = canManage ? await loadOrganizationProfile(context.organizationId) : null
  const mailReady =
    profile === null
      ? false
      : resolveMailConfig(profile.settings.mail_from_address, profile.settings.mail_from_name) !==
        null

  // 訂正版なら元の明細（送った日を出す）。本人にも見える（送ったものなので。038）
  const original =
    payslip.correctsPayslipId === null
      ? null
      : ((await getPayslip(context.organizationId, payslip.correctsPayslipId))?.payslip ?? null)
  const badge = payslipBadge(payslip, { canManage })
  const correctable = canCorrectPayslip(payslip)
  const discardable = canDiscardPayslip(payslip.status) && payslip.supersededBy === null

  const earnings = items.filter((item) => item.section === 'earning')
  const deductions = items.filter((item) => item.section === 'deduction')

  return (
    <main>
      <div className="page-head">
        <h1>
          {payslipLabel({ kind: payslip.kind, year: payslip.year, month: payslip.month })}{' '}
          <span className={`badge tone-${badge.tone}`}>{badge.label}</span>
        </h1>
        <a
          href={`/payslips/${payslip.id}/pdf`}
          target="_blank"
          rel="noreferrer"
          className="button secondary"
        >
          PDF を開く
        </a>
      </div>

      <p>
        {/* 管理者はその月の一覧へ戻す（ほかの人の明細に続けて進めるように） */}
        <Link
          href={
            canManage ? `/payslips?month=${payslip.year}-${String(payslip.month).padStart(2, '0')}` : '/payslips'
          }
        >
          ← 一覧に戻る
        </Link>
      </p>

      {saved !== undefined && (
        <p className="notice success" role="status">
          {saved === 'created'
            ? '明細を保存しました。'
            : saved === 'year-end'
              ? '年末調整の結果をこの明細に入れました。'
              : '修正を保存しました。'}
          {canManage
            ? ' 下の PDF を確かめてから「本人に送る」を押してください。この時点ではまだ送信されていません。'
            : ''}
        </p>
      )}

      {correction === 'cancelled' && (
        <p className="notice success" role="status">
          訂正をやめました（作りかけの訂正版を削除しました）。本人には、この明細が見えたままです。
        </p>
      )}

      {original !== null && (
        <p className="notice" role="note">
          この明細は、
          {original.sentAt !== null ? `${formatSentDate(original.sentAt)} に送った` : '先に送った'}
          明細の訂正版です。
          {payslip.sentAt === null && canManage && ' 直して保存したら、下の「訂正版を本人に送る」を押してください。送るまでは、本人には元の明細が見えたままです。'}{' '}
          <Link href={`/payslips/${original.id}`}>元の明細を開く</Link>
        </p>
      )}

      {payslip.supersededAt !== null && payslip.supersededBy !== null && (
        <p className="notice" role="note">
          この明細は訂正前のものです。{formatSentDate(payslip.supersededAt)} に訂正版を送りました。{' '}
          <Link href={`/payslips/${payslip.supersededBy}`}>訂正版を開く</Link>
        </p>
      )}

      {payslip.supersededAt === null && payslip.supersededBy !== null && canManage && (
        <p className="notice" role="note">
          この明細の訂正版を作っています（まだ送っていません）。本人には、この明細が見えたままです。{' '}
          <Link href={`/payslips/${payslip.supersededBy}`}>訂正版を開く</Link>
        </p>
      )}

      {payslip.status === 'discarded' && (
        <p className="notice error">
          この明細は破棄されています。
          {payslip.discardReason !== null && `（理由: ${payslip.discardReason}）`}
        </p>
      )}

      {payslip.sendError !== null && payslip.status === 'approved' && (
        <p className="notice error">送信に失敗しています: {payslip.sendError}</p>
      )}

      <section className="panel">
        <h2>{PAYSLIP_TITLES[payslip.kind]}</h2>
        <dl className="kv">
          <dt>相手</dt>
          <dd>
            {payslip.kind === 'contract' && payslip.recipient.tradeName !== null ? `${payslip.recipient.tradeName} ` : ''}
            {payslip.recipient.name} 様
          </dd>
          {payslip.kind === 'contract' && (
            <>
              <dt>登録番号</dt>
              <dd>{payslip.recipient.registrationNumber ?? 'なし'}</dd>
            </>
          )}
          {payslip.recipient.employeeCode !== null && (
            <>
              <dt>社員番号</dt>
              <dd>{payslip.recipient.employeeCode}</dd>
            </>
          )}
          <dt>対象月</dt>
          <dd>
            {payslip.year}年{payslip.month}月
          </dd>
          <dt>支払日</dt>
          <dd>{formatPayDate(payslip.payDate)}</dd>
          {payslip.sentAt !== null && (
            <>
              <dt>送信先</dt>
              <dd>{payslip.recipients.join(', ')}</dd>
            </>
          )}
        </dl>

        {payslip.kind === 'salary' && Object.keys(payslip.attendance).length > 0 && (
          <>
            <h3>勤怠</h3>
            <dl className="slip-attendance">
              {ATTENDANCE_FIELDS.filter((field) => payslip.attendance[field.key] !== undefined).map((field) => (
                <div key={field.key}>
                  <dt>{field.label}</dt>
                  <dd>{formatAttendanceValue(payslip.attendance[field.key]!, field.unit)}</dd>
                </div>
              ))}
            </dl>
          </>
        )}

        <div className="stat-grid">
          <div className="stat">
            <div className="stat-label">{EARNING_LABELS[payslip.kind]}の合計{payslip.consumptionTax > 0 ? '（消費税込み）' : ''}</div>
            <div className="stat-value">{YEN.format(payslip.grossTotal)}</div>
          </div>
          <div className="stat">
            <div className="stat-label">{DEDUCTION_LABELS[payslip.kind]}の合計</div>
            <div className="stat-value">{YEN.format(payslip.deductionTotal)}</div>
          </div>
          <div className="stat emphasise">
            <div className="stat-label">{NET_LABELS[payslip.kind]}</div>
            <div className="stat-value">{YEN.format(payslip.netTotal)}</div>
          </div>
        </div>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>区分</th>
                <th>項目</th>
                <th className="amount">金額</th>
              </tr>
            </thead>
            <tbody>
              {earnings.map((item) => (
                <tr key={`e-${item.lineNo}`}>
                  <td>{EARNING_LABELS[payslip.kind]}</td>
                  <td>
                    {item.name}
                    {!item.taxable &&
                      !item.name.includes(payslip.kind === 'contract' ? '立替' : '非課税') &&
                      (payslip.kind === 'contract' ? '（立替経費）' : '（非課税）')}
                  </td>
                  <td className="amount">{YEN.format(item.amount)} 円</td>
                </tr>
              ))}
              {payslip.consumptionTaxRate !== null && (
                <tr>
                  <td>{EARNING_LABELS[payslip.kind]}</td>
                  <td>消費税（{payslip.consumptionTaxRate}%・税抜の報酬 {YEN.format(payslip.taxableTotal)} 円に対して）</td>
                  <td className="amount">{YEN.format(payslip.consumptionTax)} 円</td>
                </tr>
              )}
              {deductions.map((item) => (
                <tr key={`d-${item.lineNo}`}>
                  <td>{DEDUCTION_LABELS[payslip.kind]}</td>
                  <td>{item.name}</td>
                  <td className="amount">− {YEN.format(item.amount)} 円</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>{NET_LABELS[payslip.kind]}</td>
                <td className="amount">
                  <strong>{YEN.format(payslip.netTotal)} 円</strong>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>

        {payslip.note !== null && <p className="muted">備考: {payslip.note}</p>}
      </section>

      <section className="panel">
        <h2>PDF の確認</h2>
        <iframe
          className="pdf-frame"
          src={`/payslips/${payslip.id}/pdf`}
          title={`${payslipLabel({ kind: payslip.kind, year: payslip.year, month: payslip.month })} の PDF`}
        />
        <p className="muted">
          本人に届くのはこの PDF です。
        </p>
      </section>

      {canManage && canSendPayslip(payslip.status) && (
        <section className="panel">
          <h2>
            {payslip.status === 'approved' ? '再送する' : original !== null ? '訂正版を本人に送る' : '本人に送る'}
          </h2>
          {!mailReady ? (
            <p className="notice error">
              メール送信の設定がまだのため送信できません。会社設定 → メールで「差出人アドレス」を設定し、
              環境変数 RESEND_API_KEY が入っていることを確認してください。
            </p>
          ) : (
            <SendPayslipForm
              payslipId={payslip.id}
              recipientName={payslip.recipient.name}
              defaultRecipients={payslip.recipients}
              isRetry={payslip.status === 'approved'}
              isCorrection={original !== null}
            />
          )}
        </section>
      )}

      {canManage && correctable && (
        <section className="panel">
          <h2>直して送り直す</h2>
          <p className="muted">
            送った明細に誤りがあったときに使います。この明細の内容を写した「訂正版」ができるので、直して本人に送ってください。
            送った明細そのものは書き換えず、「訂正前」として残ります（本人の手元の PDF と記録がずれないようにするため）。
            訂正版を送るまでは、本人にはこの明細が見えたままです。
          </p>
          <CorrectPayslipForm payslipId={payslip.id} />
        </section>
      )}

      {canManage && (canEditPayslip(payslip.status) || discardable) && (
        <section className="panel">
          <h2>そのほかの操作</h2>
          <div className="button-row">
            {canEditPayslip(payslip.status) && (
              <Link href={`/payslips/${payslip.id}/edit`} className="button secondary">
                直す
              </Link>
            )}
          </div>
          {payslip.status === 'sent' && !isEmploymentKind(payslip.kind) && (
            <p className="muted">
              送信済みの支払明細書は変更できません。誤りがあった場合は破棄して、作り直して送り直してください
              （支払明細書は仕入明細書を兼ねるため、訂正版は作りません）。
            </p>
          )}
          {discardable && (
            <div style={{ marginTop: 16 }}>
              <DiscardPayslipForm
                payslipId={payslip.id}
                label={payslipLabel({ kind: payslip.kind, year: payslip.year, month: payslip.month })}
                sent={payslip.sentAt !== null}
                correctable={correctable}
                isCorrection={original !== null}
              />
            </div>
          )}
        </section>
      )}
    </main>
  )
}
