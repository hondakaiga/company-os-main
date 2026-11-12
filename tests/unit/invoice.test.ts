import { describe, expect, it } from 'vitest'

import {
  isoToJstParts,
  jstLocalToIso,
  canDiscardInvoice,
  canEditInvoice,
  canSendInvoice,
  describeInvoiceReason,
  formatJstDateTime,
  jstToIso,
  renderInvoiceMail,
} from '@/modules/invoices/domain/invoice'
import { buildPdfModel, formatQuantity, REDUCED_RATE_NOTE } from '@/modules/invoices/domain/pdf-model'
import { calcInvoiceTotals } from '@/modules/invoices/domain/tax'

describe('操作の可否', () => {
  it('標準のメンバーは請求書を修正できない（048）。作る人は承認前のものだけ', () => {
    expect(canEditInvoice('pending_approval', 'member')).toBe(false)
    expect(canEditInvoice('scheduled', 'member')).toBe(false)
    const creator = { role: 'member' as const, customRole: { id: 'r', name: '請求書担当', capabilities: ['invoice.create' as const] } }
    expect(canEditInvoice('pending_approval', creator)).toBe(true)
    expect(canEditInvoice('scheduled', creator)).toBe(false)
    expect(canEditInvoice('scheduled', 'admin')).toBe(true)
    expect(canEditInvoice('sent', 'owner')).toBe(false)
  })

  it('送信できるのは admin 以上で、送信待ちか再送待ちのときだけ', () => {
    expect(canSendInvoice('pending_approval', 'member')).toBe(false)
    expect(canSendInvoice('pending_approval', 'admin')).toBe(true)
    expect(canSendInvoice('approved', 'owner')).toBe(true)
    expect(canSendInvoice('sent', 'owner')).toBe(false)
    expect(canSendInvoice('sending', 'owner')).toBe(false)
  })

  it('承認前の請求書は作成者本人も破棄できる。送信済みは誰も破棄できない', () => {
    expect(canDiscardInvoice('pending_approval', 'member', true)).toBe(true)
    expect(canDiscardInvoice('pending_approval', 'member', false)).toBe(false)
    expect(canDiscardInvoice('scheduled', 'admin', false)).toBe(true)
    expect(canDiscardInvoice('sent', 'owner', true)).toBe(false)
  })
})

describe('DB の理由を日本語にする', () => {
  it('行番号付きで明細の誤りを示す', () => {
    expect(describeInvoiceReason('invalid_item', { lineNo: 3 })).toContain('3 行目')
  })

  it('未知の理由でも何をすればよいかを返す', () => {
    expect(describeInvoiceReason('something_new')).toContain('やり直して')
  })
})

describe('請求書メール（要件 7-3）', () => {
  const base = {
    subjectTemplate: '【請求書】{{subject}}（{{company_name}}）',
    bodyTemplate: '',
    subject: '9月分 業務委託',
    companyName: 'ベータ工業株式会社',
    partnerName: '株式会社サンプル',
    fromName: '経理部',
    contactEmail: 'keiri@beta.example.com',
  }

  it('件名に請求概要と自社名を入れる', () => {
    expect(renderInvoiceMail(base).subject).toBe('【請求書】9月分 業務委託（ベータ工業株式会社）')
  })

  it('既定の本文は取引先名と差出人を差し込み、金額・番号・期限を含めない', () => {
    const { text } = renderInvoiceMail(base)
    expect(text.startsWith('株式会社サンプル\nご担当者様')).toBe(true)
    expect(text).toContain('ベータ工業株式会社でございます。')
    expect(text).toContain('keiri@beta.example.com')
    expect(text).not.toMatch(/円|請求書番号|支払期限|お支払期限/)
  })

  it('会社が本文を設定していればそれを使う', () => {
    const { text } = renderInvoiceMail({ ...base, bodyTemplate: '{{partner_name}} 御中\n請求書を送ります。' })
    expect(text).toBe('株式会社サンプル 御中\n請求書を送ります。')
  })

  it('知らない差し込み項目は壊さずそのまま残す', () => {
    const { subject } = renderInvoiceMail({ ...base, subjectTemplate: '{{unknown}} {{subject}}' })
    expect(subject).toBe('{{unknown}} 9月分 業務委託')
  })
})

describe('予約時刻（JST）', () => {
  it('日本時間の入力を UTC の ISO に変換する', () => {
    expect(jstToIso('2026-10-01', '09:00')).toBe('2026-10-01T00:00:00.000Z')
  })

  it('形式が違えば null', () => {
    expect(jstToIso('2026/10/01', '9:00')).toBeNull()
  })

  it('JST で表示する', () => {
    expect(formatJstDateTime('2026-09-30T15:30:00.000Z')).toBe('2026/10/01 00:30')
  })
})

describe('PDF の内容（要件 6-6）', () => {
  const items = [
    { name: '業務委託費', quantity: 3, unitPrice: 3333, taxRate: 10 as const },
    { name: '軽減税率の品目', quantity: 1, unitPrice: 1231, taxRate: 8 as const },
  ]
  const totals = calcInvoiceTotals(items, 'ceil')

  const invoice = {
    issueDate: '2026-09-20',
    dueDate: '2026-10-31',
    subject: '9月分 業務委託',
    note: null,
    billTo: { name: '株式会社サンプル', department: '経理部', contactName: '山田 太郎' },
    items: totals.lines.map((line) => ({
      name: line.name,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      taxRate: line.taxRate,
      lineAmount: line.lineAmount,
    })),
    totals: {
      subtotal10: totals.base10,
      tax10: totals.tax10,
      subtotal8: totals.base8,
      tax8: totals.tax8,
      subtotalExempt: totals.baseExempt,
      total: totals.total,
    },
  }

  const issuer = {
    companyName: 'ベータ工業',
    legalName: 'ベータ工業株式会社',
    registrationNumber: 'T1234567890123',
    postalCode: '100-0001',
    address: '東京都千代田区1-1',
    tel: '03-0000-0000',
    email: 'keiri@beta.example.com',
    bankName: 'テスト銀行',
    bankBranch: '本店',
    bankAccountType: 'ordinary' as const,
    bankAccountNumber: '1234567',
    bankAccountHolder: 'ベータコウギヨウ（カ',
  }

  it('宛名の一番下に敬称を付ける', () => {
    const model = buildPdfModel(invoice, issuer)
    expect(model.billToLines).toEqual(['株式会社サンプル', '経理部', '山田 太郎 様'])
  })

  it('発行者は正式名称と登録番号を載せる', () => {
    const model = buildPdfModel(invoice, issuer)
    expect(model.issuerLines[0]).toBe('ベータ工業株式会社')
    expect(model.issuerLines).toContain('登録番号 T1234567890123')
    expect(model.missingRequired).toEqual([])
  })

  it('軽減税率の品目に ※ を付け、備考に注記を足す', () => {
    const model = buildPdfModel(invoice, issuer)
    expect(model.rows[1]!.name).toBe('軽減税率の品目 ※')
    expect(model.rows[0]!.name).toBe('業務委託費')
    expect(model.notes).toContain(REDUCED_RATE_NOTE)
  })

  it('税率ごとの税抜合計と税額を出す', () => {
    const model = buildPdfModel(invoice, issuer)
    expect(model.totalRows.map((row) => row.label)).toEqual([
      '10%対象',
      '消費税(10%)',
      '8%対象',
      '消費税(8%)',
      '合計',
    ])
    expect(model.totalAmount).toBe(`${totals.total.toLocaleString('ja-JP')}円`)
  })

  it('8% 対象が 0 円なら 8% の行を出さない', () => {
    const only10 = calcInvoiceTotals([items[0]!], 'ceil')
    const model = buildPdfModel(
      {
        ...invoice,
        items: [invoice.items[0]!],
        totals: {
          subtotal10: only10.base10,
          tax10: only10.tax10,
          subtotal8: 0,
          tax8: 0,
          subtotalExempt: 0,
          total: only10.total,
        },
      },
      issuer,
    )
    expect(model.totalRows.map((row) => row.label)).toEqual(['10%対象', '消費税(10%)', '合計'])
    expect(model.notes).not.toContain(REDUCED_RATE_NOTE)
  })

  it('登録番号が未設定なら、欠けている必須項目として知らせる', () => {
    const model = buildPdfModel(invoice, { ...issuer, registrationNumber: null })
    expect(model.missingRequired.join()).toContain('登録番号')
  })

  it('振込先を 1 行にまとめる', () => {
    const model = buildPdfModel(invoice, issuer)
    expect(model.bankLines).toEqual(['テスト銀行 本店 普通 1234567', '口座名義 ベータコウギヨウ（カ'])
  })

  it('数量は整数ならそのまま、小数は必要な桁だけ', () => {
    expect(formatQuantity(3)).toBe('3')
    expect(formatQuantity(1.5)).toBe('1.5')
    expect(formatQuantity(0.125)).toBe('0.125')
  })
})

describe('予約日時の入力欄（日本時間）', () => {
  it('入力欄の値を日本時間として ISO に直す', () => {
    expect(jstLocalToIso('2026-10-01T09:30')).toBe('2026-10-01T00:30:00.000Z')
    expect(jstLocalToIso('')).toBeNull()
    expect(jstLocalToIso(null)).toBeNull()
  })
  it('ISO を日本時間の日付と時刻に分ける（日付がまたがる場合も）', () => {
    expect(isoToJstParts('2026-09-30T20:00:00.000Z')).toEqual({ date: '2026-10-01', time: '05:00' })
    expect(isoToJstParts(null)).toBeNull()
  })
})
