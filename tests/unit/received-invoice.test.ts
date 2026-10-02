import { describe, expect, it } from 'vitest'

import {
  acceptedAttachmentType,
  canDismiss,
  checkDismissReason,
  DISMISS_REASON_MAX,
  dueState,
  extractAddress,
  guessPartner,
  normaliseCompanyName,
  normaliseInvoiceExtraction,
  normaliseRegistrationNumber,
  routeInboundEmail,
  safeAttachmentName,
} from '@/modules/received-invoices/domain/received-invoice'
import { signPayload, verifyWebhookSignature } from '@/modules/received-invoices/domain/webhook-signature'

describe('支払期日の警告', () => {
  const today = '2026-09-20'
  it('期日を過ぎた未払いは overdue', () => {
    expect(dueState('confirmed', '2026-09-19', today)).toBe('overdue')
    expect(dueState('unconfirmed', '2026-09-01', today)).toBe('overdue')
  })
  it('7 日以内は due_soon（当日と 7 日後を含む）', () => {
    expect(dueState('confirmed', '2026-09-20', today)).toBe('due_soon')
    expect(dueState('confirmed', '2026-09-27', today)).toBe('due_soon')
    expect(dueState('confirmed', '2026-09-28', today)).toBe('ok')
  })
  it('月をまたいでも正しく数える', () => {
    expect(dueState('confirmed', '2026-10-02', '2026-09-28')).toBe('due_soon')
  })
  it('支払済・期日なしは警告しない', () => {
    expect(dueState('paid', '2026-01-01', today)).toBe('none')
    expect(dueState('confirmed', null, today)).toBe('none')
  })
})

describe('AI の読み取り結果の正規化', () => {
  it('揺れた形式を直す', () => {
    const result = normaliseInvoiceExtraction({
      issuer_name: '  株式会社 サンプル  ',
      registration_number: 'Ｔ１２３４-５６７８-９０１２３',
      invoice_number: 'INV-001',
      amount: '110,000円',
      issue_date: '2026年9月1日',
      due_date: '令和8年9月30日',
      confidence: 0.92,
    })
    expect(result).toEqual({
      issuerName: '株式会社 サンプル',
      registrationNumber: 'T1234567890123',
      invoiceNumber: 'INV-001',
      amount: 110000,
      issueDate: '2026-09-01',
      dueDate: '2026-09-30',
      confidence: 0.92,
    })
  })
  it('期日が請求日より前なら期日を捨てる（誤読とみなす）', () => {
    const result = normaliseInvoiceExtraction({ issue_date: '2026-09-30', due_date: '2026-09-01' })
    expect(result.dueDate).toBeNull()
    expect(result.issueDate).toBe('2026-09-30')
  })
  it('読めない値は null・確信度は 0', () => {
    const result = normaliseInvoiceExtraction({ issuer_name: 'null', amount: 'abc', registration_number: 'T123' })
    expect(result.issuerName).toBeNull()
    expect(result.amount).toBeNull()
    expect(result.registrationNumber).toBeNull()
    expect(result.confidence).toBe(0)
  })
  it('登録番号は T を省略しても受け付ける', () => {
    expect(normaliseRegistrationNumber('1234567890123')).toBe('T1234567890123')
  })
})

describe('取引先の推定', () => {
  const partners = [
    { id: 'p1', name: '株式会社サンプル', invoiceRegistrationNumber: 'T1111111111111' },
    { id: 'p2', name: '（株）テスト商事', invoiceRegistrationNumber: null },
    { id: 'p3', name: '同名工業', invoiceRegistrationNumber: null },
    { id: 'p4', name: '同名工業 株式会社', invoiceRegistrationNumber: null },
  ]
  it('登録番号が一致すれば名前が違っても選ぶ', () => {
    expect(guessPartner({ issuerName: '別名', registrationNumber: 'T1111111111111' }, partners)).toBe('p1')
  })
  it('法人格・空白の違いを無視して名前で選ぶ', () => {
    expect(guessPartner({ issuerName: 'テスト商事 株式会社', registrationNumber: null }, partners)).toBe('p2')
    expect(normaliseCompanyName('ＡＢＣ 株式会社')).toBe('abc')
  })
  it('候補が複数あるときは選ばない（人が選ぶ）', () => {
    expect(guessPartner({ issuerName: '同名工業', registrationNumber: null }, partners)).toBeNull()
  })
  it('一致しなければ選ばない', () => {
    expect(guessPartner({ issuerName: '知らない会社', registrationNumber: null }, partners)).toBeNull()
  })
})

describe('メール転送の振り分け', () => {
  const routes = [
    { organizationId: 'org-a', inboundAddress: 'Invoice@A.resend.app' },
    { organizationId: 'org-b', inboundAddress: 'invoice@b.example.com' },
  ]
  it('宛先の表記揺れ（名前付き・大文字）を吸収して会社を決める', () => {
    expect(routeInboundEmail(['請求書受付 <invoice@a.resend.app>'], routes)).toBe('org-a')
    expect(extractAddress('X <A@B.COM>')).toBe('a@b.com')
  })
  it('どの会社とも一致しなければ取り込まない', () => {
    expect(routeInboundEmail(['someone@example.com'], routes)).toBeNull()
  })
  it('複数の会社に一致したら取り込まない（誤配を防ぐ）', () => {
    expect(routeInboundEmail(['invoice@a.resend.app', 'invoice@b.example.com'], routes)).toBeNull()
  })
})

describe('添付ファイル', () => {
  it('PDF・画像だけを取り込む。MIME が汎用でも拡張子で判定する', () => {
    expect(acceptedAttachmentType('application/pdf', 'a.pdf')).toBe('application/pdf')
    expect(acceptedAttachmentType('application/octet-stream', '請求書.PDF')).toBe('application/pdf')
    expect(acceptedAttachmentType('image/jpg', 'x')).toBe('image/jpeg')
    expect(acceptedAttachmentType('application/zip', 'a.zip')).toBeNull()
    expect(acceptedAttachmentType(null, null)).toBeNull()
  })
  it('保存名からパスに使えない文字を除く', () => {
    expect(safeAttachmentName('../請求書:9月.pdf', 'application/pdf')).toBe('..請求書9月.pdf')
    expect(safeAttachmentName(null, 'image/png')).toBe('received.png')
  })
})

describe('Webhook の署名検証（Svix 形式）', () => {
  const secret = `whsec_${Buffer.from('test-secret-key-0123456789').toString('base64')}`
  const body = '{"type":"email.received","data":{"email_id":"abc"}}'
  const now = 1_790_000_000
  const id = 'msg_1'
  const timestamp = String(now)
  const signature = `v1,${signPayload(secret, id, timestamp, body)}`

  it('正しい署名を受け入れる（鍵の切り替え中で複数並んでいても）', () => {
    expect(verifyWebhookSignature(secret, { id, timestamp, signature }, body, now)).toEqual({ ok: true })
    expect(
      verifyWebhookSignature(secret, { id, timestamp, signature: `v1,AAAA ${signature}` }, body, now),
    ).toEqual({ ok: true })
  })
  it('本文が 1 文字でも違えば拒否する', () => {
    const result = verifyWebhookSignature(secret, { id, timestamp, signature }, body.replace('abc', 'abd'), now)
    expect(result).toEqual({ ok: false, reason: 'signature_mismatch' })
  })
  it('別の鍵の署名は拒否する', () => {
    const other = `whsec_${Buffer.from('another-key').toString('base64')}`
    expect(verifyWebhookSignature(other, { id, timestamp, signature }, body, now).ok).toBe(false)
  })
  it('5 分以上ずれた時刻は拒否する（再送攻撃の防止）', () => {
    expect(verifyWebhookSignature(secret, { id, timestamp, signature }, body, now + 301)).toEqual({
      ok: false,
      reason: 'timestamp_out_of_range',
    })
  })
  it('ヘッダが欠けていれば拒否する', () => {
    expect(verifyWebhookSignature(secret, { id: null, timestamp, signature }, body, now)).toEqual({
      ok: false,
      reason: 'missing_headers',
    })
  })
})

describe('対象外（請求書ではないメール）の仕分け', () => {
  it('未確認で、まだ外していないものだけ外せる', () => {
    expect(canDismiss('unconfirmed', null)).toBe(true)
  })

  it('確認済・支払済は外せない（会計上の記録のため）', () => {
    expect(canDismiss('confirmed', null)).toBe(false)
    expect(canDismiss('paid', null)).toBe(false)
  })

  it('すでに外したものは二重に外せない', () => {
    expect(canDismiss('unconfirmed', '2026-10-02T00:00:00Z')).toBe(false)
  })

  it('理由は必須（空・空白だけは受け付けない）', () => {
    expect(checkDismissReason(null).ok).toBe(false)
    expect(checkDismissReason('').ok).toBe(false)
    expect(checkDismissReason('   ').ok).toBe(false)
  })

  it('前後の空白は落として受け付ける', () => {
    const result = checkDismissReason('  広告メールのため  ')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.reason).toBe('広告メールのため')
  })

  it('長すぎる理由は受け付けない', () => {
    expect(checkDismissReason('あ'.repeat(DISMISS_REASON_MAX)).ok).toBe(true)
    expect(checkDismissReason('あ'.repeat(DISMISS_REASON_MAX + 1)).ok).toBe(false)
  })
})
