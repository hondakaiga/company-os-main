/**
 * メール転送（Resend Webhook）の取り込み処理。
 * DB・Resend・保存先・AI はモックにして、振り分けと二重取り込み防止の流れを確かめる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const inserted: Array<Record<string, unknown>> = []
const existing = new Set<string>()

vi.mock('@/modules/received-invoices/inbound/system-repository', () => ({
  loadInboundRoutes: async () => [{ organizationId: 'org-a', inboundAddress: 'invoice@a.resend.app' }],
  listPartnerCandidatesForSystem: async () => [
    { id: 'partner-1', name: '株式会社サンプル', invoiceRegistrationNumber: null },
  ],
  isAlreadyReceived: async (_org: string, emailId: string, key: string) => existing.has(`${emailId}:${key}`),
  insertInboundReceivedInvoice: async (input: Record<string, unknown>) => {
    const key = `${input['emailId']}:${input['attachmentKey']}`
    if (existing.has(key)) return null
    existing.add(key)
    inserted.push(input)
    return `rcv-${inserted.length}`
  },
  recordEmailEvent: async () => true,
}))

const DEFAULT_ATTACHMENTS = [
  { id: 'att-1', filename: '請求書.pdf', content_type: 'application/pdf', size: 10, download_url: 'https://x.resend.com/a' },
  { id: 'att-2', filename: 'logo.gif', content_type: 'image/gif', size: 10, download_url: 'https://x.resend.com/b' },
]

/** Resend の添付一覧。テストごとに差し替える。 */
let attachmentList: Array<Record<string, unknown>> = DEFAULT_ATTACHMENTS

vi.mock('@/modules/received-invoices/inbound/resend-api', () => ({
  listInboundAttachments: async () => attachmentList,
  downloadInboundAttachment: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),
}))

vi.mock('@/modules/files/documents', () => ({ storeDocument: async () => 'file-1' }))
vi.mock('@/modules/audit/record', () => ({ recordSystemAudit: async () => undefined }))
vi.mock('@/modules/ai/repository', () => ({ linkAiReview: async () => undefined }))
vi.mock('@/modules/received-invoices/intake', () => ({
  EMPTY_DRAFT: {
    partnerId: null, issuerName: null, invoiceNumber: null, amount: null,
    issueDate: null, dueDate: null, aiConfidence: null, aiReviewId: null,
  },
  readInvoiceDraft: async () => ({
    partnerId: 'partner-1', issuerName: '株式会社サンプル', invoiceNumber: 'INV-1', amount: 110000,
    issueDate: '2026-09-01', dueDate: '2026-09-30', aiConfidence: 0.9, aiReviewId: null,
  }),
}))

const { handleResendWebhook } = await import('@/modules/received-invoices/inbound/process')

function received(to: string[], attachments = [{ id: 'att-1' }, { id: 'att-2' }]) {
  return { type: 'email.received', data: { email_id: 'mail-1', from: '仕入先 <ap@vendor.example.com>', to, subject: '9月分請求書', attachments } }
}

describe('受領請求書のメール取り込み', () => {
  beforeEach(() => {
    inserted.length = 0
    existing.clear()
    attachmentList = DEFAULT_ATTACHMENTS
  })

  it('会社の受信アドレス宛てなら、PDF 添付だけを未確認として登録する', async () => {
    const outcome = await handleResendWebhook(received(['Invoice@A.resend.app']))
    expect(outcome).toEqual({ handled: 'received', organizationId: 'org-a', created: 1, skipped: 0 })
    expect(inserted[0]).toMatchObject({
      organizationId: 'org-a', attachmentKey: 'att-1', fileId: 'file-1', senderEmail: 'ap@vendor.example.com',
      partnerId: 'partner-1', amount: 110000, dueDate: '2026-09-30',
    })
  })

  it('同じ Webhook が再送されても二重に登録しない', async () => {
    await handleResendWebhook(received(['invoice@a.resend.app']))
    const again = await handleResendWebhook(received(['invoice@a.resend.app']))
    expect(again).toMatchObject({ created: 0, skipped: 1 })
    expect(inserted).toHaveLength(1)
  })

  it('どの会社の受信アドレスでもなければ取り込まない', async () => {
    const outcome = await handleResendWebhook(received(['other@example.com']))
    expect(outcome).toMatchObject({ organizationId: null, created: 0 })
    expect(inserted).toHaveLength(0)
  })

  it('添付のないメールは登録しない（請求書は必ずファイルで届く）', async () => {
    const outcome = await handleResendWebhook(received(['invoice@a.resend.app'], []))
    expect(outcome).toMatchObject({ created: 0, skipped: 1 })
    expect(inserted).toHaveLength(0)
  })

  it('PDF・画像でない添付（Excel など）は「要確認」として 1 件登録する', async () => {
    // 添付はあるが、受け入れる形式が 1 つも無い場合。
    // 中身は読めないが、ここで捨てると Excel で届いた請求書の支払いが落ちる。
    attachmentList = [
      { id: 'att-x', filename: '請求書.xlsx', content_type: 'application/vnd.ms-excel', size: 10, download_url: 'https://x.resend.com/x' },
    ]
    const outcome = await handleResendWebhook(received(['invoice@a.resend.app'], [{ id: 'att-x' }]))
    expect(outcome).toMatchObject({ created: 1 })
    expect(inserted[0]).toMatchObject({ attachmentKey: 'no-attachment', fileId: null })
    expect((inserted[0]!['rawEmail'] as Record<string, unknown>)['intake_issue']).toMatch(/PDF・画像以外/)
  })

  it('送信したメールの配信結果は記録に回す。知らない種類は無視する', async () => {
    expect(await handleResendWebhook({ type: 'email.bounced', data: { email_id: 'x' } })).toEqual({ handled: 'event', recorded: true })
    expect(await handleResendWebhook({ type: 'contact.created', data: {} })).toMatchObject({ handled: 'ignored' })
  })
})
