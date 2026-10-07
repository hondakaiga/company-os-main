/**
 * 給与明細 / 支払明細書の検査。
 *
 * 個人の収入の記録なので、金額が 1 円でもずれたら信用を失う。
 * 支給と控除の区別、合計の出し方、送る前に止める条件をここで固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  DEDUCTION_LABELS,
  EARNING_LABELS,
  NET_LABELS,
  PAYSLIP_KINDS,
  PAYSLIP_STATUSES,
  PAYSLIP_TITLES,
  canDiscardPayslip,
  canEditPayslip,
  canSendPayslip,
  checkPayslipItems,
  describePayslipReason,
  formatPayDate,
  isPayslipKind,
  payslipStatusTone,
  previewTotals,
  renderPayslipMail,
  type PayslipItemInput,
} from '@/modules/payslips/domain/payslip'
import { buildPayslipPdfModel } from '@/modules/payslips/domain/pdf-model'

const earning = (name: string, amount: number): PayslipItemInput => ({
  section: 'earning',
  name,
  amount,
})
const deduction = (name: string, amount: number): PayslipItemInput => ({
  section: 'deduction',
  name,
  amount,
})

describe('種類', () => {
  it('雇用と業務委託で表題が変わる', () => {
    expect(PAYSLIP_TITLES.salary).toBe('給与明細')
    expect(PAYSLIP_TITLES.contract).toBe('支払明細書')
  })

  it('どの種類にも言葉が用意されている', () => {
    for (const kind of PAYSLIP_KINDS) {
      expect(EARNING_LABELS[kind]).not.toBe('')
      expect(DEDUCTION_LABELS[kind]).not.toBe('')
      expect(NET_LABELS[kind]).not.toBe('')
    }
  })

  it('知らない種類は受け付けない', () => {
    expect(isPayslipKind('salary')).toBe(true)
    expect(isPayslipKind('bonus')).toBe(false)
    expect(isPayslipKind(null)).toBe(false)
  })
})

describe('合計', () => {
  it('支給から控除を引く', () => {
    const totals = previewTotals([
      earning('基本給', 250_000),
      earning('歩合給', 80_000),
      deduction('源泉徴収税', 33_000),
    ])
    expect(totals.gross).toBe(330_000)
    expect(totals.deduction).toBe(33_000)
    expect(totals.net).toBe(297_000)
  })

  it('1 行も無ければ 0', () => {
    expect(previewTotals([])).toEqual({ gross: 0, deduction: 0, net: 0 })
  })

  it('マイナスの行は数えない（支給にマイナスを入れて控除のつもり、を防ぐ）', () => {
    const totals = previewTotals([earning('基本給', 250_000), earning('調整', -50_000)])
    expect(totals.gross).toBe(250_000)
  })
})

describe('行の検査', () => {
  it('名前も金額も空の行は落とす（使わなかった行）', () => {
    const checked = checkPayslipItems([earning('基本給', 250_000), earning('', 0)])
    expect(checked.items).toHaveLength(1)
    expect(checked.issues).toHaveLength(0)
  })

  it('金額だけ入れて名前が無い行は誤りにする', () => {
    const checked = checkPayslipItems([earning('', 1000)])
    expect(checked.issues.some((issue) => issue.message.includes('項目名'))).toBe(true)
  })

  it('名前だけ入れて金額が 0 の行は残す（0 円の項目を出したい場合がある）', () => {
    const checked = checkPayslipItems([earning('基本給', 250_000), earning('時間外手当', 0)])
    expect(checked.items).toHaveLength(2)
    expect(checked.issues).toHaveLength(0)
  })

  it('マイナスの金額は誤りにする', () => {
    const checked = checkPayslipItems([earning('基本給', -1)])
    expect(checked.issues.some((issue) => issue.message.includes('0 以上'))).toBe(true)
  })

  it('小数は誤りにする', () => {
    const checked = checkPayslipItems([earning('基本給', 1000.5)])
    expect(checked.issues).not.toHaveLength(0)
  })

  it('1 行も残らなければ誤りにする', () => {
    const checked = checkPayslipItems([])
    expect(checked.issues.some((issue) => issue.message.includes('1 行以上'))).toBe(true)
  })

  it('控除が支給を超えたら誤りにする（差引がマイナスになる明細は作らせない）', () => {
    const checked = checkPayslipItems([earning('基本給', 10_000), deduction('源泉徴収税', 20_000)])
    expect(checked.issues.some((issue) => issue.message.includes('超えて'))).toBe(true)
  })

  it('控除と支給がちょうど同じなら通る（差引 0 円）', () => {
    const checked = checkPayslipItems([earning('基本給', 10_000), deduction('立替相殺', 10_000)])
    expect(checked.issues).toHaveLength(0)
    expect(previewTotals(checked.items).net).toBe(0)
  })

  it('前後の空白は落とす', () => {
    const checked = checkPayslipItems([earning('  基本給  ', 1000)])
    expect(checked.items[0]?.name).toBe('基本給')
  })
})

describe('状態でできることが変わる', () => {
  it('直せるのは送信前だけ', () => {
    expect(canEditPayslip('draft')).toBe(true)
    expect(canEditPayslip('pending_approval')).toBe(true)
    expect(canEditPayslip('approved')).toBe(false)
    expect(canEditPayslip('sent')).toBe(false)
    expect(canEditPayslip('discarded')).toBe(false)
  })

  it('送れるのは送信待ちと承認済みだけ', () => {
    expect(canSendPayslip('pending_approval')).toBe(true)
    expect(canSendPayslip('approved')).toBe(true)
    expect(canSendPayslip('sending')).toBe(false)
    expect(canSendPayslip('sent')).toBe(false)
  })

  it('送信中と破棄済み以外は破棄できる（送信済みも破棄して作り直せる）', () => {
    expect(canDiscardPayslip('sent')).toBe(true)
    expect(canDiscardPayslip('sending')).toBe(false)
    expect(canDiscardPayslip('discarded')).toBe(false)
  })

  it('どの状態にも色と名前がある', () => {
    for (const status of PAYSLIP_STATUSES) {
      expect(payslipStatusTone(status)).not.toBe('')
    }
  })
})

describe('理由の日本語', () => {
  it('行番号があれば何行目かを出す', () => {
    expect(describePayslipReason('invalid_item', { lineNo: 3 })).toContain('3 行目')
  })

  it('知らない理由でも、やることが分かる文を返す', () => {
    expect(describePayslipReason('???')).toContain('再読み込み')
  })
})

describe('メールの文面', () => {
  const base = {
    subjectTemplate: '{{year}}年{{month}}月の{{title}}（{{company_name}}）',
    bodyTemplate: '',
    year: 2026,
    month: 10,
    recipientName: '本田 海河',
    companyName: 'ベータ工業株式会社',
    fromName: null,
    contactEmail: 'keiri@example.com',
  }

  it('件名に対象月と表題が入る', () => {
    const mail = renderPayslipMail({ ...base, kind: 'salary' })
    expect(mail.subject).toBe('2026年10月の給与明細（ベータ工業株式会社）')
  })

  it('業務委託なら表題が変わる', () => {
    const mail = renderPayslipMail({ ...base, kind: 'contract' })
    expect(mail.subject).toContain('支払明細書')
  })

  it('本文に金額を書かない（誤送信と転送を考える）', () => {
    const mail = renderPayslipMail({ ...base, kind: 'salary' })
    expect(mail.text).toContain('本田 海河')
    expect(mail.text).not.toMatch(/[0-9]{1,3},[0-9]{3}/)
  })

  it('差し込み項目に金額が無い', () => {
    const mail = renderPayslipMail({
      ...base,
      kind: 'salary',
      bodyTemplate: '{{net_total}} {{gross_total}}',
    })
    // 置き換えられず、そのまま残る＝金額を出す手段が無い
    expect(mail.text).toBe('{{net_total}} {{gross_total}}')
  })
})

describe('PDF に出す内容', () => {
  const issuer = {
    companyName: 'ベータ工業',
    legalName: 'ベータ工業株式会社',
    postalCode: '150-0001',
    address: '東京都渋谷区1-1-1',
    tel: '03-0000-0000',
    email: 'keiri@example.com',
  }

  const input = {
    slipNumber: 'PAY-2026-0001',
    kind: 'contract' as const,
    year: 2026,
    month: 10,
    payDate: '2026-11-25',
    note: '10 月分のご精算です。',
    recipient: { name: '本田 海河', employeeCode: 'E-001' },
    earnings: [{ name: '業務委託報酬', amount: 330_000 }],
    deductions: [{ name: '源泉徴収税', amount: 33_693 }],
    totals: { gross: 330_000, deduction: 33_693, net: 296_307 },
  }

  it('表題と差引の呼び方が種類で変わる', () => {
    const contract = buildPayslipPdfModel(input, issuer)
    expect(contract.title).toBe('支払明細書')
    expect(contract.netLabel).toBe('お支払額')

    const salary = buildPayslipPdfModel({ ...input, kind: 'salary' }, issuer)
    expect(salary.title).toBe('給与明細')
    expect(salary.netLabel).toBe('差引支給額')
  })

  it('金額に円を付けて 3 桁区切りにする', () => {
    const model = buildPayslipPdfModel(input, issuer)
    expect(model.netAmount).toBe('296,307円')
    expect(model.earningTotal).toBe('330,000円')
    expect(model.deductionTotal).toBe('33,693円')
  })

  it('宛名に敬称を付け、社員番号があれば添える', () => {
    const model = buildPayslipPdfModel(input, issuer)
    expect(model.recipientLines[0]).toBe('本田 海河 様')
    expect(model.recipientLines[1]).toContain('E-001')
  })

  it('社員番号が無ければ行を増やさない', () => {
    const model = buildPayslipPdfModel(
      { ...input, recipient: { name: '本田 海河', employeeCode: null } },
      issuer,
    )
    expect(model.recipientLines).toHaveLength(1)
  })

  it('正式名称があれば発行者はそちらを使う', () => {
    const model = buildPayslipPdfModel(input, issuer)
    expect(model.issuerLines[0]).toBe('ベータ工業株式会社')
  })

  it('支払の性質を備考に残す（税の扱いが種類で違うため）', () => {
    expect(buildPayslipPdfModel(input, issuer).notes.join('')).toContain('業務委託')
    expect(buildPayslipPdfModel({ ...input, kind: 'salary' }, issuer).notes.join('')).toContain(
      '雇用',
    )
  })

  it('支払日が無ければ「—」にする', () => {
    const model = buildPayslipPdfModel({ ...input, payDate: null }, issuer)
    expect(model.payDateLine).toContain('—')
  })

  it('対象月を「2026年10月分」で出す', () => {
    expect(buildPayslipPdfModel(input, issuer).period).toBe('2026年10月分')
  })
})

describe('支払日の表示', () => {
  it('スラッシュ区切りにする', () => {
    expect(formatPayDate('2026-11-25')).toBe('2026/11/25')
  })

  it('空欄は「—」', () => {
    expect(formatPayDate(null)).toBe('—')
    expect(formatPayDate('')).toBe('—')
  })
})
