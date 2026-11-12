'use server'

/**
 * 請求書の Server Action（要件 6-1）。
 *
 *   作成・修正 → saveInvoiceAction      （誰でも。保存＝送信待ち。送信はされない）
 *   送信・予約 → approveInvoiceAction   （承認者のみ。PDF を作って確定させる）
 *   破棄       → discardInvoiceAction   （承認者、または承認前なら作成者）
 *
 * 権限・状態の最終的な判定は DB 関数が行う。ここで先に確かめるのは、
 * 利用者に分かりやすいメッセージを返すためと、無駄な PDF 生成を避けるため。
 */

import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { recordAudit } from '@/modules/audit/record'
import { notifyLine } from '@/modules/line/notify'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { resolveMailConfig } from '@/modules/mail/resend'
import { listPartners } from '@/modules/partners/repository'
import { parseEmailList } from '@/modules/shared/domain/email-list'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { invoiceLabel } from '@/modules/shared/domain/document-number'
import { integer, list, requiredText, text } from '@/modules/shared/form-data'

import { calcDueDate, formatPlainDate, parsePlainDate } from './domain/due-date'
import {
  canDiscardInvoice,
  canSendInvoice,
  describeInvoiceReason,
  jstLocalToIso,
  jstToIso,
} from './domain/invoice'
import {
  formatParseErrors,
  parseInvoiceItems,
  parseItemRows,
  type ItemRowInput,
} from './domain/parse-items'
import { loadOrganizationProfile, renderPdfFor, storeInvoicePdf } from './profile'
import { deliverInvoice } from './send/delivery'
import {
  beginInvoiceSend,
  discardInvoice,
  getInvoice,
  listPaymentTermRules,
  recordInvoicePayment,
  recoverStuckInvoice,
  registerPartnerForInvoice,
  saveInvoice,
  voidInvoicePayment,
  type RpcResult,
} from './repository'

const INVOICES_PATH = '/invoices'
const YEN = new Intl.NumberFormat('ja-JP')

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

function reasonMessage(result: RpcResult): string {
  return describeInvoiceReason(result.reason ?? '', {
    ...(result.line_no !== undefined ? { lineNo: result.line_no } : {}),
    ...(result.address !== undefined ? { address: result.address } : {}),
  })
}

// ---------------------------------------------------------------------------
// 作成・修正
// ---------------------------------------------------------------------------

function readRows(formData: FormData): ItemRowInput[] {
  const names = formData.getAll('item_name').map(String)
  const quantities = formData.getAll('item_quantity').map(String)
  const prices = formData.getAll('item_unit_price').map(String)
  const rates = formData.getAll('item_tax_rate').map(String)

  return names.map((name, index) => ({
    name,
    quantity: quantities[index] ?? '',
    unitPrice: prices[index] ?? '',
    taxRate: rates[index] ?? '10',
  }))
}

/** フォームの取引先欄で「＋ 新規取引先」を選んだときの値（invoice-form.tsx の NEW_PARTNER と同じ）。 */
const NEW_PARTNER = '__new__'

interface NewPartnerFields {
  name: string
  department: string | null
  contactName: string | null
  honorific: string | null
  category: string | null
  email: string | null
  cc: string[]
  paymentTermId: string | null
}

/** 「新規取引先の情報」を読む。誤りがあれば fieldErrors に入れる（登録はまだしない）。 */
function readNewPartner(formData: FormData, fieldErrors: Record<string, string>): NewPartnerFields {
  const name = text(formData, 'new_name') ?? ''
  if (name === '') fieldErrors['new_name'] = '新規取引先の会社名を入力してください。'

  const email = text(formData, 'new_email')
  if (email !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    fieldErrors['new_email'] = '宛先メールアドレスの形式が正しくありません。'
  }

  const cc = parseEmailList(text(formData, 'new_cc'))
  if (!cc.ok) fieldErrors['new_cc'] = `CC の形式が正しくないアドレスがあります: ${cc.invalid.join(', ')}`

  const honorific = text(formData, 'new_honorific')

  return {
    name,
    department: text(formData, 'new_department'),
    contactName: text(formData, 'new_contact_name'),
    honorific: honorific === '御中' || honorific === '様' ? honorific : '御中',
    category: text(formData, 'new_category'),
    email,
    cc: cc.ok ? cc.emails : [],
    paymentTermId: text(formData, 'new_payment_term_id'),
  }
}

export async function saveInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'invoice.create')

  const invoiceId = text(formData, 'invoice_id')
  const partnerChoice = text(formData, 'partner_id')
  const subject = requiredText(formData, 'subject')
  const note = text(formData, 'note')
  const inputMode = text(formData, 'input_mode') === 'bulk' ? 'bulk' : 'rows'

  const fieldErrors: Record<string, string> = {}
  if (partnerChoice === null) fieldErrors['partner_id'] = '取引先を選んでください。'
  if (subject === '') fieldErrors['subject'] = '請求概要を入力してください。'

  // 請求日: 空欄なら今日（GAS 版と同じ）
  const issueDateText = text(formData, 'issue_date') ?? todayInJst()
  const issueDate = parsePlainDate(issueDateText)
  if (issueDate === null) fieldErrors['issue_date'] = '請求日を正しく入力してください。'

  // 送信タイミング: 希望として保存する。実際に送る・予約するのは承認者（要件 6-1 絶対要件 1・2）
  const timing = text(formData, 'send_timing')
  const sendMode = timing === 'schedule' ? 'schedule' : 'now'
  if (timing !== 'now' && timing !== 'schedule') fieldErrors['send_timing'] = '送信タイミングを選んでください。'
  const sendAt = sendMode === 'schedule' ? jstLocalToIso(text(formData, 'send_at')) : null
  if (sendMode === 'schedule' && sendAt === null) {
    fieldErrors['send_at'] = '「日時を指定して予約」を選んだ場合は、予約日時を入力してください。'
  }

  const newPartner = partnerChoice === NEW_PARTNER ? readNewPartner(formData, fieldErrors) : null

  // 明細: 書き方の形式（GAS 版）か表入力のどちらか（要件 6-2）
  const parsed =
    inputMode === 'bulk'
      ? parseInvoiceItems(requiredText(formData, 'bulk_items'))
      : parseItemRows(readRows(formData))

  if (!parsed.ok) {
    // 1 件でも誤りがあれば保存しない。誤りはすべて列挙する（docs/ui-rules.md 6 章）
    return failure(`明細を確認してください。\n${formatParseErrors(parsed.errors)}`, fieldErrors)
  }

  if (Object.keys(fieldErrors).length > 0) return failure('入力内容を確認してください。', fieldErrors)

  // 取引先を確定する（新規ならマスタに登録する。GAS 版の「＋ 新規取引先」）
  let partnerId: string
  let partnerCreated = false
  if (newPartner !== null) {
    const registered = await registerPartnerForInvoice({ organizationId: context.organizationId, ...newPartner })
    if (!registered.ok) return failure(reasonMessage(registered))
    partnerId = String(registered['partner_id'])
    partnerCreated = registered['created'] === true
  } else {
    partnerId = partnerChoice!
  }

  const partners = await listPartners(context.organizationId)
  const partner = partners.find((item) => item.id === partnerId)
  if (partner === undefined) {
    return failure('取引先が見つかりません。', { partner_id: '一覧から選び直してください。' })
  }

  if (partnerCreated) {
    await recordAudit(context, {
      action: 'partner.created',
      targetType: 'partner',
      targetId: partner.id,
      after: { name: partner.name, email: partner.email, ccEmails: partner.ccEmails, via: 'invoice_form' },
    })
  }

  // 支払期日が空欄なら、取引先の支払サイトから計算する（要件 6-4）
  let dueDate = text(formData, 'due_date')
  if (dueDate === null) {
    const terms = await listPaymentTermRules(context.organizationId)
    const rule = terms.find((term) => term.id === partner.paymentTermId)?.rule ?? null
    dueDate = formatPlainDate(calcDueDate(issueDate!, rule))
  } else if (parsePlainDate(dueDate) === null) {
    return failure('支払期日を正しく入力してください。', { due_date: 'YYYY-MM-DD の形式で入力してください。' })
  }

  // 振込先: 画面で選ぶ。空欄（既定のまま）なら DB が既定の口座を使う。
  // 存在しない口座・他組織の口座は DB 側で弾かれる（bank_account_not_found）。
  const bankAccountId = text(formData, 'bank_account_id')

  const result = await saveInvoice({
    invoiceId,
    partnerId: partner.id,
    issueDate: issueDateText,
    dueDate,
    subject,
    note,
    items: parsed.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate ?? 10,
    })),
    sendMode,
    sendAt,
    bankAccountId,
  })

  if (!result.ok) return failure(reasonMessage(result))

  const savedId = String(result['invoice_id'])
  const created = result['created'] === true

  await recordAudit(context, {
    action: created ? 'invoice.created' : 'invoice.updated',
    targetType: 'invoice',
    targetId: savedId,
    after: {
      partnerId: partner.id,
      subject,
      total: result['total'],
      itemCount: parsed.items.length,
      requestedSendMode: sendMode,
      requestedSendAt: sendAt,
      bankAccountId,
    },
  })

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/${savedId}`)

  // 保存した請求書の画面へ。承認者はそこで PDF を確認して送信する。
  redirect(`${INVOICES_PATH}/${savedId}?saved=${created ? 'created' : 'updated'}`)
}

// ---------------------------------------------------------------------------
// 送信する / 予約を承認
// ---------------------------------------------------------------------------

export async function approveInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'invoice.send')

  const invoiceId = requiredText(formData, 'invoice_id')
  const mode = text(formData, 'mode') === 'schedule' ? 'schedule' : 'now'
  const recipients = list(formData, 'recipients')
  const ccParsed = parseEmailList(text(formData, 'cc'))
  if (!ccParsed.ok) {
    return failure(`CC の形式が正しくないアドレスがあります: ${ccParsed.invalid.join(', ')}`, { cc: 'CC を確認してください。' })
  }

  let scheduledAt: string | null = null
  if (mode === 'schedule') {
    scheduledAt = jstToIso(requiredText(formData, 'schedule_date'), requiredText(formData, 'schedule_time'))
    if (scheduledAt === null) {
      return failure('予約する日付と時刻を入力してください。', { schedule_date: '日付と時刻を指定してください。' })
    }
  }

  const loaded = await getInvoice(context.organizationId, invoiceId)
  if (loaded === null) return failure('請求書が見つかりません。')
  const { items } = loaded
  const { invoice } = loaded

  if (!canSendInvoice(invoice.status, context.access)) {
    return failure(describeInvoiceReason('not_sendable'))
  }
  if (recipients.length === 0) {
    return failure('送信先のメールアドレスを入力してください。', { recipients: '1 件以上入力してください。' })
  }

  // 送れないことが分かっているのに承認だけ進めない
  const profile = await loadOrganizationProfile(context.organizationId)
  if (resolveMailConfig(profile.settings.mail_from_address, profile.settings.mail_from_name) === null) {
    return failure(
      'メール送信の設定がまだのため送信できません。会社設定 → メールで「差出人アドレス」を設定し、' +
        '環境変数 RESEND_API_KEY が入っていることを確認してください。PDF は「PDF を開く」から確認できます。',
    )
  }

  // 承認者が見る PDF を、この時点の内容で作って保存する（ADR 0007 決定 3）
  const partners = await listPartners(context.organizationId)
  const partner = partners.find((item) => item.id === invoice.partnerId)

  const { bytes } = await renderPdfFor(invoice, items, profile)
  const pdfFileId = await storeInvoicePdf({
    invoice,
    pdf: bytes,
    partnerCategory: partner?.category ?? null,
    settings: profile.settings,
    uploadedBy: context.userId,
  })

  const begun = await beginInvoiceSend({ invoiceId, mode, scheduledAt, recipients, cc: ccParsed.emails, pdfFileId })
  if (!begun.ok) return failure(reasonMessage(begun))

  const cleanedRecipients = (begun['recipients'] as string[] | undefined) ?? recipients
  const cleanedCc = (begun['cc'] as string[] | undefined) ?? ccParsed.emails

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/${invoiceId}`)

  if (mode === 'schedule') {
    await recordAudit(context, {
      action: 'invoice.scheduled',
      targetType: 'invoice',
      targetId: invoiceId,
      after: {
        subject: invoice.subject,
        scheduledAt,
        recipients: cleanedRecipients,
        cc: cleanedCc,
        total: invoice.total,
        pdfFileId,
      },
    })

    // 結果は詳細画面の上に出す。承認の欄は承認すると消えるため、以前は結果も一緒に消えていた（2026-11-01）
    redirect(`${INVOICES_PATH}/${invoiceId}?saved=scheduled`)
  }

  await recordAudit(context, {
    action: 'invoice.approved',
    targetType: 'invoice',
    targetId: invoiceId,
    after: { subject: invoice.subject, recipients: cleanedRecipients, cc: cleanedCc, total: invoice.total, pdfFileId },
  })

  const delivered = await deliverInvoice(context.organizationId, invoiceId)

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/${invoiceId}`)

  if (!delivered.ok) {
    await recordAudit(context, {
      action: 'invoice.send_failed',
      targetType: 'invoice',
      targetId: invoiceId,
      after: { subject: invoice.subject, error: delivered.message },
    })
    return failure(
      `送信に失敗しました。承認は残っているので、原因を直してから「再送する」を押してください。\n${delivered.message}`,
    )
  }

  await recordAudit(context, {
    action: 'invoice.sent',
    targetType: 'invoice',
    targetId: invoiceId,
    after: { subject: invoice.subject, recipients: delivered.recipients, total: invoice.total },
  })

  // LINE へ知らせる（管理者へ）
  // 送り終わるのを待たずに画面へ返す（通知は応答の後に送る。失敗しても例外は出ない）
  after(() =>
    notifyLine({
      organizationId: context.organizationId,
      event: 'invoice_sent',
      context: {
        title: invoice.subject,
        amount: invoice.total,
        path: `${INVOICES_PATH}/${invoiceId}`,
      },
    }),
  )

  // 結果は詳細画面の上に出す（承認の欄は送ると消えるため）（2026-11-01）
  redirect(`${INVOICES_PATH}/${invoiceId}?saved=sent${delivered.safeMode ? '&safe=1' : ''}`)
}

// ---------------------------------------------------------------------------
// 破棄
// ---------------------------------------------------------------------------

export async function discardInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'invoice.create')

  const invoiceId = requiredText(formData, 'invoice_id')
  const reason = text(formData, 'reason')

  const loaded = await getInvoice(context.organizationId, invoiceId)
  if (loaded === null) return failure('請求書が見つかりません。')

  const { invoice } = loaded
  if (!canDiscardInvoice(invoice.status, context.access, invoice.createdBy === context.userId)) {
    return failure(describeInvoiceReason('not_discardable'))
  }

  const result = await discardInvoice(invoiceId, reason)
  if (!result.ok) return failure(reasonMessage(result))

  await recordAudit(context, {
    action: 'invoice.discarded',
    targetType: 'invoice',
    targetId: invoiceId,
    before: { status: invoice.status },
    after: { subject: invoice.subject, reason },
  })

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/${invoiceId}`)

  // 一度も取引先に送っていない作りかけは「削除」になり、一覧からも消える（039。番号の有無ではなく送ったかで見分ける）
  if (invoice.sentAt === null && invoice.invoiceNumber === null) redirect(`${INVOICES_PATH}?deleted=1`)

  return success(
    `${invoiceLabel({ subject: invoice.subject, partnerName: invoice.billTo.name })} を破棄しました。取引先に送ったものなので、破棄済みとして残ります。`,
  )
}

// ---------------------------------------------------------------------------
// 「送信中」のまま止まった請求書を確認する
// ---------------------------------------------------------------------------

export async function recoverStuckInvoiceAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'invoice.send')

  const invoiceId = requiredText(formData, 'invoice_id')
  const loaded = await getInvoice(context.organizationId, invoiceId)
  if (loaded === null) return failure('請求書が見つかりません。')

  const result = await recoverStuckInvoice(invoiceId)
  if (!result.ok) return failure(reasonMessage(result))

  const status = String(result['status'])

  await recordAudit(context, {
    action: status === 'sent' ? 'invoice.sent' : 'invoice.send_failed',
    targetType: 'invoice',
    targetId: invoiceId,
    after: {
      subject: loaded.invoice.subject,
      recoveredFromStuckSending: true,
      status,
    },
  })

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/${invoiceId}`)

  return success(
    status === 'sent'
      ? '送信記録に成功の記録があったため、「送信済み」にしました。'
      : '送信記録に成功の記録がなかったため、「未送信」に戻しました。宛先を確認して「再送する」を押してください。',
  )
}

// ---------------------------------------------------------------------------
// 入金の記録（022）
//
// 【どこまでをここで確かめるか】
//   権限・状態・残額の最終判定は DB 関数（app.record_invoice_payment）が行う。
//   ここで先に確かめるのは、数字として読めない入力をそのまま DB に送らず、
//   「どの欄を直せばよいか」を利用者に返すためだけである。
// ---------------------------------------------------------------------------

export async function recordInvoicePaymentAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  // 入金の記録・取り消しは「入金を記録する」を持つ人だけ（invoice.payment。047 で送信から分けた）
  requireCapability(context, 'invoice.payment')

  const invoiceId = requiredText(formData, 'invoice_id')
  const loaded = await getInvoice(context.organizationId, invoiceId)
  if (loaded === null) return failure('請求書が見つかりません。')

  const paidOn = text(formData, 'paid_on')
  if (paidOn === null) {
    return failure('入金日を入力してください。', { paid_on: '入金日を入力してください。' })
  }
  if (paidOn > todayInJst()) {
    return failure('入金日に未来の日付は入れられません。通帳に入った日を入力してください。', {
      paid_on: '今日より後の日付は入れられません。',
    })
  }

  const amount = integer(formData, 'amount')
  if (amount === null || amount <= 0) {
    return failure('入金額は 1 円以上の数字で入力してください。', {
      amount: '半角の数字で入力してください（例: 110000）。',
    })
  }

  const result = await recordInvoicePayment({
    invoiceId,
    paidOn,
    amount,
    method: text(formData, 'method'),
    note: text(formData, 'note'),
  })

  if (!result.ok) {
    const message = describeInvoiceReason(result.reason ?? '', {
      ...(result.remaining !== undefined ? { remaining: result.remaining } : {}),
    })
    return failure(message, result.reason === 'amount_exceeds_outstanding' ? { amount: message } : undefined)
  }

  await recordAudit(context, {
    action: 'invoice.payment_recorded',
    targetType: 'invoice',
    targetId: invoiceId,
    after: {
      subject: loaded.invoice.subject,
      paymentId: result['payment_id'],
      paidOn,
      amount,
      remaining: result.remaining ?? null,
    },
  })

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/unpaid`)
  revalidatePath(`${INVOICES_PATH}/${invoiceId}`)

  const remaining = result.remaining ?? 0
  return success(
    remaining === 0
      ? `${YEN.format(amount)} 円の入金を記録しました。全額の入金が済みました。`
      : `${YEN.format(amount)} 円の入金を記録しました。残り ${YEN.format(remaining)} 円です。`,
  )
}

/**
 * 入金の記録を取り消す。
 *
 * 行は消さない。金額や日付を直す経路も作らない。
 * 直したいときは「取り消して、正しい内容でもう 1 件記録する」。
 * そうしておくと、通帳と突き合わせた記録が後からすり替わらない。
 */
export async function voidInvoicePaymentAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  if (!context.settings.invoice_enabled) return failure('請求書の機能が使えない設定です（会社設定）。')
  requireCapability(context, 'invoice.payment')

  const invoiceId = requiredText(formData, 'invoice_id')
  const paymentId = requiredText(formData, 'payment_id')

  const loaded = await getInvoice(context.organizationId, invoiceId)
  if (loaded === null) return failure('請求書が見つかりません。')

  const reason = text(formData, 'void_reason')
  if (reason === null) {
    return failure('取り消す理由を入力してください。', {
      void_reason: '「金額の入力間違い」など、後から見て分かる理由を書いてください。',
    })
  }

  const result = await voidInvoicePayment(paymentId, reason)
  if (!result.ok) return failure(reasonMessage(result))

  await recordAudit(context, {
    action: 'invoice.payment_voided',
    targetType: 'invoice',
    targetId: invoiceId,
    after: {
      subject: loaded.invoice.subject,
      paymentId,
      reason,
    },
  })

  revalidatePath(INVOICES_PATH)
  revalidatePath(`${INVOICES_PATH}/unpaid`)
  revalidatePath(`${INVOICES_PATH}/${invoiceId}`)

  return success('入金の記録を取り消しました。記録そのものは履歴として残ります。')
}
