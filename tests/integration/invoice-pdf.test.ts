/**
 * 請求書 PDF を実際に生成して確かめる。
 *
 * 描画ライブラリとフォントの組み合わせは、型検査や単体テストでは壊れたことに気づけない
 * （日本語が豆腐になる、長い品目名が枠からはみ出す、など）。
 * ここで実際に PDF を作り、文字が埋め込まれていることを確認する。
 *
 * 生成した PDF は PDF_OUT を指定するとそこに保存する（目視確認用）。
 */

import { writeFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { buildPdfModel } from '@/modules/invoices/domain/pdf-model'
import { calcInvoiceTotals } from '@/modules/invoices/domain/tax'
import { renderInvoicePdf } from '@/modules/invoices/pdf'

function sample(lineCount: number) {
  const inputs = Array.from({ length: lineCount }, (_, index) => ({
    name:
      index === 1
        ? '軽減税率対象の飲料（会議用・ペットボトル 500ml × 24 本入り）'
        : index === 2
          ? 'とても長い品目名が枠からはみ出さずに折り返されることを確認するための品目名です。切り捨ててはいけません。'
          : `業務委託費 ${index + 1}`,
    quantity: index === 3 ? 1.5 : 1,
    unitPrice: index === 4 ? -5000 : 120000 + index,
    taxRate: (index === 1 ? 8 : 10) as 8 | 10,
  }))
  const totals = calcInvoiceTotals(inputs, 'ceil')

  return buildPdfModel(
    {
      invoiceNumber: 'BETA-2026-0001',
      issueDate: '2026-09-20',
      dueDate: '2026-10-31',
      subject: '9月分 業務委託費',
      note: 'お振込手数料は貴社にてご負担ください。',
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
    },
    {
      companyName: 'ベータ工業',
      legalName: 'ベータ工業株式会社',
      registrationNumber: 'T1234567890123',
      postalCode: '100-0001',
      address: '東京都千代田区千代田1-1',
      tel: '03-0000-0000',
      email: 'keiri@beta.example.com',
      bankName: 'テスト銀行',
      bankBranch: '本店営業部',
      bankAccountType: 'ordinary',
      bankAccountNumber: '1234567',
      bankAccountHolder: 'ベータコウギヨウ（カ',
    },
  )
}

describe('請求書 PDF の生成', () => {
  it('日本語フォントを埋め込んだ PDF が作れる', async () => {
    const pdf = await renderInvoicePdf(sample(6))

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    // フォントがサブセットで埋め込まれている（豆腐にならない）
    expect(pdf.toString('latin1')).toMatch(/NotoSansJP/)
    // 必要な文字だけを埋め込むので、フォント 1 本分（5MB）より十分小さい
    expect(pdf.byteLength).toBeLessThan(500_000)

    if (process.env['PDF_OUT']) writeFileSync(process.env['PDF_OUT'], pdf)
  })

  it('明細が多くても生成でき、複数ページになる', async () => {
    const pdf = await renderInvoicePdf(sample(45))
    const pages = pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []
    expect(pages.length).toBeGreaterThanOrEqual(2)

    if (process.env['PDF_OUT_LONG']) writeFileSync(process.env['PDF_OUT_LONG'], pdf)
  })
})
