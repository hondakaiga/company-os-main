/**
 * 明細の PDF を実際に生成して確かめる。
 *
 * 描画ライブラリとフォントの組み合わせは、型検査や単体テストでは壊れたことに気づけない
 * （日本語が豆腐になる、長い項目名が枠からはみ出す、など）。
 * ここで実際に PDF を作り、文字が埋め込まれていることを確認する。
 *
 * 生成した PDF は PAYSLIP_PDF_OUT を指定するとそこに保存する（目視確認用）。
 */

import { writeFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { buildPayslipPdfModel } from '@/modules/payslips/domain/pdf-model'
import { renderPayslipPdf } from '@/modules/payslips/pdf'
import type { PayslipKind } from '@/modules/payslips/domain/payslip'

function sample(kind: PayslipKind, lineCount = 5, correction = false) {
  const earnings = Array.from({ length: lineCount }, (_, index) => ({
    name:
      index === 1
        ? 'とても長い項目名が枠からはみ出さずに折り返されることを確認するための項目名です。切り捨ててはいけません。'
        : `支給項目 ${index + 1}`,
    amount: 100_000 + index * 1_234,
  }))
  const deductions = [
    { name: kind === 'contract' ? '源泉徴収税' : '健康保険料', amount: 33_693 },
    { name: kind === 'contract' ? '振込手数料' : '厚生年金保険料', amount: 440 },
  ]

  const gross = earnings.reduce((sum, item) => sum + item.amount, 0)
  const deduction = deductions.reduce((sum, item) => sum + item.amount, 0)

  return buildPayslipPdfModel(
    {
      kind,
      year: 2026,
      month: 10,
      payDate: '2026-11-25',
      note: '不明な点があればご連絡ください。',
      recipient: {
        name: '本田 海河',
        employeeCode: 'E-001',
        registrationNumber: kind === 'contract' ? 'T1234567890123' : null,
        tradeName: kind === 'contract' ? 'ホンダ企画' : null,
      },
      earnings: kind === 'contract' ? [...earnings, { name: '立替経費（交通費）', amount: 4_080, taxable: false }] : earnings,
      deductions,
      totals:
        kind === 'contract'
          ? { gross: gross + 4_080 + Math.round(gross / 10), deduction, net: gross + 4_080 + Math.round(gross / 10) - deduction }
          : { gross, deduction, net: gross - deduction },
      attendance: { work_days: 20, absence_days: 0, paid_leave_days: 1, work_hours: 160, overtime_hours: 12.5 },
      taxableTotal: gross,
      consumptionTaxRate: kind === 'contract' ? 10 : null,
      consumptionTax: kind === 'contract' ? Math.round(gross / 10) : 0,
      correctionOf: correction ? { originalSentAt: '2026-10-24T03:00:00Z' } : null,
    },
    {
      companyName: 'ベータ工業',
      legalName: 'ベータ工業株式会社',
      postalCode: '100-0001',
      address: '東京都千代田区千代田1-1',
      tel: '03-0000-0000',
      email: 'keiri@beta.example.com',
    },
  )
}

describe('明細 PDF の生成', () => {
  it('日本語フォントを埋め込んだ PDF が作れる（支払明細書）', async () => {
    const pdf = await renderPayslipPdf(sample('contract'))

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    // フォントがサブセットで埋め込まれている（豆腐にならない）
    expect(pdf.toString('latin1')).toMatch(/BIZUDPGothic/)
    // 必要な文字だけを埋め込むので、フォント 1 本分（5MB）より十分小さい
    expect(pdf.byteLength).toBeLessThan(500_000)

    if (process.env['PAYSLIP_PDF_OUT']) writeFileSync(process.env['PAYSLIP_PDF_OUT'], pdf)
  })

  it('給与明細書でも作れる（勤怠・支給・控除・合計）', async () => {
    const pdf = await renderPayslipPdf(sample('salary'))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')

    if (process.env['PAYSLIP_PDF_OUT_SALARY'])
      writeFileSync(process.env['PAYSLIP_PDF_OUT_SALARY'], pdf)
  })

  it('賞与明細書でも作れる', async () => {
    const pdf = await renderPayslipPdf(sample('bonus', 1))
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')

    if (process.env['PAYSLIP_PDF_OUT_BONUS']) writeFileSync(process.env['PAYSLIP_PDF_OUT_BONUS'], pdf)
  })

  it('A4 1 枚に収める（行が少なければ大きな文字で、支給 40 行でも 1 枚）', async () => {
    for (const kind of ['salary', 'bonus', 'contract'] as const) {
      for (const count of [1, 5, 8, 12, 20, 30, 40]) {
        const pdf = await renderPayslipPdf(sample(kind, count))
        const pages = pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []
        expect(pages.length, `${kind} ${count} 行`).toBe(1)
      }
    }
  })

  it('訂正版（表題に「（訂正）」・備考に一文）も A4 1 枚に収める', async () => {
    for (const count of [5, 30]) {
      const pdf = await renderPayslipPdf(sample('salary', count, true))
      const pages = pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []
      expect(pages.length, `訂正版 ${count} 行`).toBe(1)
    }
    if (process.env['PAYSLIP_PDF_OUT_CORRECTION'])
      writeFileSync(process.env['PAYSLIP_PDF_OUT_CORRECTION'], await renderPayslipPdf(sample('salary', 5, true)))
  })

  it('控除が 1 件も無くても生成できる', async () => {
    const model = buildPayslipPdfModel(
      {
        kind: 'contract',
        year: 2026,
        month: 10,
        payDate: null,
        note: null,
        recipient: { name: '佐藤 あすか', employeeCode: null },
        earnings: [{ name: '業務委託報酬', amount: 50_000 }],
        deductions: [],
        totals: { gross: 50_000, deduction: 0, net: 50_000 },
      },
      {
        companyName: 'ベータ工業',
        legalName: null,
        postalCode: null,
        address: null,
        tel: null,
        email: null,
      },
    )

    const pdf = await renderPayslipPdf(model)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })
})

describe('文字の大きさの選び方', () => {
  it('行が少ないほど大きい組から試す（大きい順に並んでいる）', async () => {
    const { PAYSLIP_FITS, firstFitIndex } = await import('@/modules/payslips/pdf')
    for (let i = 1; i < PAYSLIP_FITS.length; i++) {
      expect(PAYSLIP_FITS[i]!.scale).toBeLessThanOrEqual(PAYSLIP_FITS[i - 1]!.scale)
      expect(PAYSLIP_FITS[i]!.padY).toBeLessThan(PAYSLIP_FITS[i - 1]!.padY)
    }
    // ふつうの明細（8 行まで）は、いちばん大きい組
    expect(firstFitIndex(5)).toBe(0)
    expect(firstFitIndex(8)).toBe(0)
    for (let rows = 1; rows < 60; rows++) expect(firstFitIndex(rows + 1)).toBeGreaterThanOrEqual(firstFitIndex(rows))
  })
})
