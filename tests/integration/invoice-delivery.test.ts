/**
 * 請求書の送信経路を通しで確かめる。
 *
 * 【なぜこの検査が要るのか】
 *   送信は「PDF を読む → メールを送る → 結果を DB に戻す」の 3 段で、
 *   途中で落ちても必ず結果を戻さないと、請求書が「送信中」のまま固まり、
 *   画面から再送も訂正もできなくなる。実際に起きると業務が止まる。
 *
 *   単体テストは各部品しか見ておらず、この 3 段のつなぎ目は誰も見ていなかった。
 *   ここでは外部（DB・Resend）だけを差し替え、つなぎ目の振る舞いを検査する。
 *
 * 【特に守りたいこと】
 *   - どの失敗経路でも finish_invoice_send が必ず呼ばれる（固まらない）
 *   - 送るのは承認時に保存した PDF（送信時に作り直さない）
 *   - 同じ試行を二重に送らない鍵が、試行回数ごとに変わる
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Invoice } from '@/modules/invoices/repository'

// ---------------------------------------------------------------------------
// 外部との境界だけを差し替える
// ---------------------------------------------------------------------------

const finishCalls: Array<{ succeeded: boolean; message: string | null }> = []
const recordedEmails: Array<{ ok: boolean; error: string | null }> = []
const sendCalls: Array<Record<string, unknown>> = []

let invoice: Invoice
let pdfBytes: Uint8Array | null = new Uint8Array([1, 2, 3])
let mailConfigured = true
let sendResult: { ok: boolean; providerMessageId: string | null; error: string | null; originalTo?: string[] } = {
  ok: true,
  providerMessageId: 'msg_1',
  error: null,
}

vi.mock('@/modules/invoices/repository', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    getInvoice: vi.fn(async () => ({ invoice, items: [] })),
    finishInvoiceSend: vi.fn(async (_id: string, succeeded: boolean, message: string | null) => {
      finishCalls.push({ succeeded, message })
      return { ok: true }
    }),
  }
})

vi.mock('@/modules/invoices/profile', () => ({
  loadOrganizationProfile: vi.fn(async () => ({
    name: '株式会社テスト',
    legalName: '株式会社テスト',
    settings: {
      mail_from_address: mailConfigured ? 'noreply@example.com' : null,
      mail_from_name: '株式会社テスト',
      mail_bcc: [],
      contact_email: 'info@example.com',
      invoice_mail_subject_template: '【請求書】{{subject}}（{{company_name}}）',
      invoice_mail_body_template: '',
    },
  })),
}))

vi.mock('@/modules/files/documents', () => ({
  readDocument: vi.fn(async () =>
    pdfBytes === null ? null : { bytes: pdfBytes, fileName: 'a.pdf', mimeType: 'application/pdf' },
  ),
}))

vi.mock('@/modules/mail/repository', () => ({
  recordEmail: vi.fn(async (input: { ok: boolean; error: string | null }) => {
    recordedEmails.push({ ok: input.ok, error: input.error })
  }),
}))

vi.mock('@/modules/mail/resend', () => ({
  resolveMailConfig: (from: string | null) => (from === null ? null : { from, safeMode: true }),
  createResendProvider: () => ({
    send: async (input: Record<string, unknown>) => {
      sendCalls.push(input)
      return sendResult
    },
  }),
}))

vi.mock('@/modules/audit/record', () => ({ recordSystemAudit: vi.fn(async () => undefined) }))

const { deliverInvoice } = await import('@/modules/invoices/send/delivery')

// ---------------------------------------------------------------------------

function baseInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-1',
    organizationId: 'org-1',
    invoiceNumber: null,
    partnerId: 'p-1',
    billTo: { name: '株式会社取引先', lines: [] } as unknown as Invoice['billTo'],
    bankAccountId: null,
    bank: null,
    recipients: ['keiri@example.co.jp'],
    cc: [],
    requestedSendMode: 'now',
    requestedSendAt: null,
    issueDate: '2026-09-30',
    dueDate: '2026-10-31',
    subject: '9月分 業務委託費',
    note: null,
    status: 'sending',
    subtotal10: 100000,
    tax10: 10000,
    subtotal8: 0,
    tax8: 0,
    subtotalExempt: 0,
    total: 110000,
    taxRound: 'round',
    scheduledAt: null,
    approvedBy: 'member-1',
    approvedAt: '2026-09-30T00:00:00Z',
    sentAt: null,
    pdfFileId: 'file-1',
    correctsInvoiceId: null,
    discardedAt: null,
    discardReason: null,
    sendError: null,
    sendAttempts: 1,
    lastSendAttemptAt: null,
    createdBy: 'member-1',
    createdAt: '2026-09-30T00:00:00Z',
    ...overrides,
  }
}

describe('請求書の送信', () => {
  beforeEach(() => {
    finishCalls.length = 0
    recordedEmails.length = 0
    sendCalls.length = 0
    invoice = baseInvoice()
    pdfBytes = new Uint8Array([1, 2, 3])
    mailConfigured = true
    sendResult = { ok: true, providerMessageId: 'msg_1', error: null }
  })

  it('送信できたら、成功として DB に戻す', async () => {
    const outcome = await deliverInvoice('org-1', 'inv-1')

    expect(outcome.ok).toBe(true)
    expect(finishCalls).toEqual([{ succeeded: true, message: null }])
    expect(recordedEmails).toEqual([{ ok: true, error: null }])
  })

  it('承認時に保存した PDF を添付する（送信時に作り直さない）', async () => {
    await deliverInvoice('org-1', 'inv-1')

    const attachments = sendCalls[0]?.['attachments'] as Array<{ filename: string; content: Uint8Array }>
    expect(attachments).toHaveLength(1)
    // 番号は付けない（039）。「請求日_請求概要.pdf」
    expect(attachments[0]?.filename).toMatch(/^\d{8}_.+\.pdf$/)
    expect(Array.from(attachments[0]?.content ?? [])).toEqual([1, 2, 3])
  })

  it('同じ試行を二重に送らない鍵が、試行回数ごとに変わる', async () => {
    await deliverInvoice('org-1', 'inv-1')
    const first = sendCalls[0]?.['idempotencyKey']

    invoice = baseInvoice({ sendAttempts: 2 })
    await deliverInvoice('org-1', 'inv-1')
    const second = sendCalls[1]?.['idempotencyKey']

    expect(first).toBe('invoice-inv-1-1')
    expect(second).toBe('invoice-inv-1-2')
    expect(first).not.toBe(second)
  })

  // ── ここから下が本題。どの失敗でも「送信中」のまま固まらないこと ──

  it('メール送信に失敗しても、失敗として DB に戻す', async () => {
    sendResult = { ok: false, providerMessageId: null, error: '宛先が拒否されました' }

    const outcome = await deliverInvoice('org-1', 'inv-1')

    expect(outcome.ok).toBe(false)
    expect(finishCalls).toEqual([{ succeeded: false, message: '宛先が拒否されました' }])
    // 失敗も送信記録に残す（何が起きたか後から追えるように）
    expect(recordedEmails).toEqual([{ ok: false, error: '宛先が拒否されました' }])
  })

  it('PDF が見つからなくても、失敗として DB に戻す', async () => {
    pdfBytes = null

    const outcome = await deliverInvoice('org-1', 'inv-1')

    expect(outcome.ok).toBe(false)
    expect(finishCalls).toHaveLength(1)
    expect(finishCalls[0]?.succeeded).toBe(false)
  })

  it('メールが未設定でも、失敗として DB に戻す', async () => {
    mailConfigured = false

    const outcome = await deliverInvoice('org-1', 'inv-1')

    expect(outcome.ok).toBe(false)
    expect(finishCalls).toHaveLength(1)
    expect(finishCalls[0]?.succeeded).toBe(false)
    // 送信を試みてすらいない
    expect(sendCalls).toHaveLength(0)
  })

  it('PDF が未保存なら、送信を試みずに失敗として戻す', async () => {
    invoice = baseInvoice({ pdfFileId: null })

    const outcome = await deliverInvoice('org-1', 'inv-1')

    expect(outcome.ok).toBe(false)
    expect(sendCalls).toHaveLength(0)
    expect(finishCalls[0]?.succeeded).toBe(false)
  })

  it('「送信中」でない請求書は送らず、状態も書き換えない', async () => {
    invoice = baseInvoice({ status: 'sent' })

    const outcome = await deliverInvoice('org-1', 'inv-1')

    expect(outcome.ok).toBe(false)
    expect(sendCalls).toHaveLength(0)
    // ここで finish を呼ぶと、送信済みの請求書を壊してしまう
    expect(finishCalls).toHaveLength(0)
  })
})
