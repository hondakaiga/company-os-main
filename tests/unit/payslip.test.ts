/**
 * 給与明細 / 支払明細書の検査。
 *
 * 個人の収入の記録なので、金額が 1 円でもずれたら信用を失う。
 * 支給と控除の区別、合計の出し方、送る前に止める条件をここで固定する。
 */

import { categoriesFor, categoryLabel, categoryOf, inferCategory } from '@/modules/payslips/domain/item-category'
import { describe, expect, it } from 'vitest'

import {
  DEDUCTION_LABELS,
  EARNING_LABELS,
  NET_LABELS,
  PAYSLIP_KINDS,
  PAYSLIP_STATUSES,
  PAYSLIP_TITLES,
  canCorrectPayslip,
  canDiscardPayslip,
  canEditPayslip,
  correctionNotice,
  formatSentDate,
  payslipBadge,
  canSendPayslip,
  checkPayslipItems,
  describePayslipReason,
  formatPayDate,
  isPayslipKind,
  kindsFor,
  parseAttendanceInput,
  parseRegistrationNumber,
  payslipStatusTone,
  previewTotals,
  readAttendance,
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
  it('給与・賞与・業務委託で表題が変わる', () => {
    expect(PAYSLIP_TITLES.salary).toBe('給与明細書')
    expect(PAYSLIP_TITLES.bonus).toBe('賞与明細書')
    expect(PAYSLIP_TITLES.contract).toBe('支払明細書')
  })

  it('雇用形態で作れる種類が決まる（賞与はオプション）', () => {
    expect(kindsFor('employee', false)).toEqual(['salary'])
    expect(kindsFor('employee', true)).toEqual(['salary', 'bonus'])
    expect(kindsFor('contractor', true)).toEqual(['contract'])
    expect(kindsFor(null, false)).toEqual(['salary', 'contract'])
  })

  it('項目名から行の種類の目安を付ける（041）', () => {
    expect(inferCategory('salary', 'earning', '通勤手当')).toBe('commute')
    expect(inferCategory('salary', 'earning', '基本給')).toBe('pay')
    expect(inferCategory('salary', 'earning', '立替精算')).toBe('reimburse')
    expect(inferCategory('salary', 'earning', '年末調整還付')).toBe('year_end')
    expect(inferCategory('contract', 'earning', '立替経費')).toBe('reimburse')
    expect(inferCategory('contract', 'earning', '業務委託報酬')).toBe('pay')
    expect(inferCategory('contract', 'earning', '交通費', false)).toBe('reimburse')
    expect(inferCategory('salary', 'deduction', '健康保険料')).toBe('social')
    expect(inferCategory('salary', 'deduction', '子ども・子育て支援金')).toBe('social')
    expect(inferCategory('salary', 'deduction', '源泉所得税')).toBe('income_tax')
    expect(inferCategory('salary', 'deduction', '市民税・県民税')).toBe('resident_tax')
    expect(inferCategory('salary', 'deduction', '年末調整徴収')).toBe('year_end')
    expect(inferCategory('salary', 'deduction', '社宅費')).toBe('other')
  })

  it('入っている種類は名前より優先する。種類が合わない値は名前から', () => {
    expect(categoryOf('salary', { section: 'deduction', name: '保険', category: 'social' })).toBe('social')
    expect(categoryOf('salary', { section: 'deduction', name: '健康保険料', category: 'other' })).toBe('other')
    expect(categoryOf('salary', { section: 'deduction', name: '健康保険料', category: null })).toBe('social')
    expect(categoryOf('salary', { section: 'earning', name: '通勤手当', category: 'social' })).toBe('commute')
    expect(categoriesFor('contract', 'earning')).toEqual(['pay', 'reimburse'])
    expect(categoryLabel('contract', 'deduction', 'income_tax')).toBe('源泉徴収税')
  })

  it('登録番号は T＋13 桁（全角・ハイフン・小文字の t は整える）', () => {
    expect(parseRegistrationNumber('T1234567890123')).toEqual({ ok: true, value: 'T1234567890123' })
    expect(parseRegistrationNumber('ｔ１２３４-５６７８-９０１２３')).toEqual({ ok: true, value: 'T1234567890123' })
    expect(parseRegistrationNumber('')).toEqual({ ok: true, value: null })
    expect(parseRegistrationNumber('1234567890123')).toEqual({ ok: false })
    expect(parseRegistrationNumber('T123')).toEqual({ ok: false })
  })

  it('勤怠: 空欄は載せず、0〜999.9 の数だけ受け付ける', () => {
    expect(parseAttendanceInput({ work_days: '20', overtime_hours: '１２．５', absence_days: '' })).toEqual({
      ok: true,
      value: { work_days: 20, overtime_hours: 12.5 },
    })
    expect(parseAttendanceInput({ work_days: '-1' }).ok).toBe(false)
    expect(parseAttendanceInput({ work_hours: '1000' }).ok).toBe(false)
    expect(parseAttendanceInput({ work_hours: '7.555' }).ok).toBe(false)
    expect(readAttendance({ work_days: 20, unknown: 3, overtime_hours: '5' })).toEqual({ work_days: 20 })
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
    expect(isPayslipKind('bonus')).toBe(true)
    expect(isPayslipKind('gift')).toBe(false)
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
    expect(previewTotals([])).toEqual({ gross: 0, deduction: 0, net: 0, taxable: 0, consumptionTax: 0 })
  })

  it('業務委託の消費税は、税の対象の行（税抜の報酬）の合計に 1 回だけかける（DB と同じ式）', () => {
    const totals = previewTotals(
      [
        { section: 'earning', name: '報酬A', amount: 100_001 },
        { section: 'earning', name: '報酬B', amount: 200_000 },
        { section: 'earning', name: '立替経費', amount: 4_080, taxable: false },
        deduction('源泉徴収税', 30_630),
      ],
      { rate: 10, mode: 'round' },
    )
    expect(totals.taxable).toBe(300_001)
    expect(totals.consumptionTax).toBe(30_000)
    expect(totals.gross).toBe(300_001 + 4_080 + 30_000)
    expect(totals.net).toBe(300_001 + 4_080 + 30_000 - 30_630)
    expect(previewTotals([{ section: 'earning', name: '報酬', amount: 15 }], { rate: 10, mode: 'ceil' }).consumptionTax).toBe(2)
    expect(previewTotals([{ section: 'earning', name: '報酬', amount: 15 }], { rate: 10, mode: 'floor' }).consumptionTax).toBe(1)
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
    expect(mail.subject).toBe('2026年10月の給与明細書（ベータ工業株式会社）')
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

describe('訂正版（038）', () => {
  const sent = {
    kind: 'salary' as const,
    status: 'sent' as const,
    supersededBy: null,
    supersededAt: null,
    correctsPayslipId: null,
  }

  it('送った給与明細書・賞与明細書だけ「直して送り直す」を出す', () => {
    expect(canCorrectPayslip(sent)).toBe(true)
    expect(canCorrectPayslip({ ...sent, kind: 'bonus' })).toBe(true)
    // 支払明細書は仕入明細書を兼ねるので、破棄して作り直す
    expect(canCorrectPayslip({ ...sent, kind: 'contract' })).toBe(false)
    // 送る前はそのまま直す
    expect(canCorrectPayslip({ ...sent, status: 'pending_approval' })).toBe(false)
    expect(canCorrectPayslip({ ...sent, status: 'discarded' })).toBe(false)
    // すでに訂正版がある
    expect(canCorrectPayslip({ ...sent, supersededBy: 'x' })).toBe(false)
  })

  it('状態の表示: 訂正前・訂正中・訂正版', () => {
    expect(payslipBadge({ ...sent, supersededBy: 'x', supersededAt: '2026-10-25T01:00:00Z' }, { canManage: false }).label).toBe(
      '訂正前（訂正版あり）',
    )
    // 訂正中は管理者だけに見せる。本人には送信済みのまま
    expect(payslipBadge({ ...sent, supersededBy: 'x' }, { canManage: true }).label).toBe('送信済み・訂正中')
    expect(payslipBadge({ ...sent, supersededBy: 'x' }, { canManage: false }).label).toBe('送信済み')
    expect(payslipBadge({ ...sent, correctsPayslipId: 'o' }, { canManage: true }).label).toBe('送信済み（訂正版）')
    expect(
      payslipBadge({ ...sent, status: 'pending_approval', correctsPayslipId: 'o' }, { canManage: true }).label,
    ).toBe('送信待ち（未送信）（訂正版）')
    expect(payslipBadge(sent, { canManage: true })).toEqual({ label: '送信済み', tone: 'green' })
  })

  it('送った日は日本時間で出す', () => {
    // 2026-10-24 23:30 UTC は日本時間で 10/25
    expect(formatSentDate('2026-10-24T23:30:00Z')).toBe('2026/10/25')
    expect(formatSentDate('2026-10-24T03:00:00+00:00')).toBe('2026/10/24')
  })

  it('メール: 件名の頭に【訂正】、本文の最初の段落のあとに訂正の一文', () => {
    const mail = renderPayslipMail({
      subjectTemplate: '{{year}}年{{month}}月分の{{title}}',
      bodyTemplate: '',
      kind: 'salary',
      year: 2026,
      month: 9,
      recipientName: '本田 海河',
      companyName: 'ベータ工業株式会社',
      fromName: null,
      contactEmail: null,
      correctionOf: { originalSentAt: '2026-10-10T01:00:00Z' },
    })
    expect(mail.subject).toBe('【訂正】2026年9月分の給与明細書')
    expect(mail.text.startsWith('本田 海河 様\n\n【訂正】2026/10/10 にお送りした明細')).toBe(true)
    expect(mail.text).toContain(correctionNotice('2026-10-10T01:00:00Z'))
    expect(mail.text).not.toMatch(/[0-9]{1,3},[0-9]{3}/)
  })

  it('メール: 訂正版でなければ何も足さない', () => {
    const mail = renderPayslipMail({
      subjectTemplate: '{{title}}',
      bodyTemplate: '',
      kind: 'salary',
      year: 2026,
      month: 9,
      recipientName: '本田 海河',
      companyName: 'ベータ工業株式会社',
      fromName: null,
      contactEmail: null,
    })
    expect(mail.subject).toBe('給与明細書')
    expect(mail.text).not.toContain('訂正')
  })

  it('理由の日本語がある', () => {
    for (const reason of ['not_correctable_kind', 'not_correctable', 'already_corrected', 'has_correction', 'correction_locked']) {
      expect(describePayslipReason(reason)).not.toContain('処理を完了できませんでした')
    }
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

  it('訂正版は表題に「（訂正）」、備考の頭に訂正の一文', () => {
    const model = buildPayslipPdfModel(
      { ...input, kind: 'salary', correctionOf: { originalSentAt: '2026-10-10T01:00:00Z' } },
      issuer,
    )
    expect(model.title).toBe('給与明細書（訂正）')
    expect(model.notes[0]).toBe(correctionNotice('2026-10-10T01:00:00Z'))
    expect(model.notes).toContain('10 月分のご精算です。')
    expect(buildPayslipPdfModel({ ...input, kind: 'salary' }, issuer).title).toBe('給与明細書')
  })

  it('表題と差引の呼び方が種類で変わる（給与明細書・賞与明細書・支払明細書）', () => {
    const contract = buildPayslipPdfModel(input, issuer)
    expect(contract.title).toBe('支払明細書')
    expect(contract.netLabel).toBe('お支払額')
    expect(contract.format).toBe('contract')

    const salary = buildPayslipPdfModel({ ...input, kind: 'salary' }, issuer)
    expect(salary.title).toBe('給与明細書')
    expect(salary.netLabel).toBe('差引支給額')
    expect(salary.format).toBe('employment')

    const bonus = buildPayslipPdfModel({ ...input, kind: 'bonus' }, issuer)
    expect(bonus.title).toBe('賞与明細書')
    expect(bonus.period).toBe('2026年10月 賞与')
  })

  it('金額に円を付けて 3 桁区切りにする', () => {
    const model = buildPayslipPdfModel(input, issuer)
    expect(model.netAmount).toBe('296,307円')
    expect(model.format === 'contract' && model.feeTotal).toBe('330,000円')
    expect(model.format === 'contract' && model.deductionTotal).toBe('33,693円')
  })

  it('給与明細書は、宛名に敬称と社員番号を添える', () => {
    const model = buildPayslipPdfModel({ ...input, kind: 'salary' }, issuer)
    expect(model.recipientLines[0]).toBe('本田 海河 様')
    expect(model.recipientLines[1]).toContain('E-001')
  })

  it('社員番号が無ければ行を増やさない', () => {
    const model = buildPayslipPdfModel(
      { ...input, kind: 'salary', recipient: { name: '本田 海河', employeeCode: null } },
      issuer,
    )
    expect(model.recipientLines).toHaveLength(1)
  })

  it('支払明細書は、屋号と登録番号を宛名に載せる（社員番号は載せない）', () => {
    const model = buildPayslipPdfModel(
      {
        ...input,
        recipient: { name: '本田 海河', employeeCode: 'E-001', registrationNumber: 'T1234567890123', tradeName: 'ホンダ企画' },
      },
      issuer,
    )
    expect(model.recipientLines).toEqual(['ホンダ企画 本田 海河 様', '登録番号: T1234567890123'])
    const none = buildPayslipPdfModel(input, issuer)
    expect(none.recipientLines).toEqual(['本田 海河 様', '登録番号: なし'])
  })

  it('支払明細書: 税抜の報酬・消費税・立替経費・差引を分けて出す', () => {
    const model = buildPayslipPdfModel(
      {
        ...input,
        recipient: { name: '本田 海河', employeeCode: null, registrationNumber: 'T1234567890123', tradeName: null },
        earnings: [
          { name: '業務委託報酬', amount: 300_000, taxable: true },
          { name: '立替経費', amount: 4_080, taxable: false },
        ],
        deductions: [{ name: '源泉徴収税', amount: 30_630 }],
        totals: { gross: 334_080, deduction: 30_630, net: 303_450 },
        consumptionTaxRate: 10,
        consumptionTax: 30_000,
        taxableTotal: 300_000,
      },
      issuer,
    )
    if (model.format !== 'contract') throw new Error('支払明細書の書式になっていない')
    expect(model.fees).toEqual([{ name: '業務委託報酬', amount: '300,000円' }])
    expect(model.feeSubtotal).toBe('300,000円')
    expect(model.taxLine).toEqual({ name: '消費税（10%）', amount: '30,000円' })
    expect(model.feeTotal).toBe('330,000円')
    expect(model.expenses).toEqual([{ name: '立替経費', amount: '4,080円' }])
    expect(model.withholdings).toEqual([{ name: '源泉徴収税', amount: '30,630円' }])
    expect(model.netAmount).toBe('303,450円')
    // 登録番号があり消費税を載せるときは、仕入明細書として確認の期限を書く
    expect(model.notes.join('')).toContain('7 日以内')
  })

  it('支払明細書: 登録番号が無ければ、仕入明細書の一文は載せない', () => {
    const model = buildPayslipPdfModel({ ...input, consumptionTaxRate: 10, consumptionTax: 33_000 }, issuer)
    expect(model.notes.join('')).not.toContain('7 日以内')
    expect(model.notes.join('')).toContain('業務委託')
  })

  it('給与明細書: 勤怠を入れた項目だけ載せ、控除は社会保険料 → 税金 → そのほかの順に見出しなしで並べる', () => {
    const model = buildPayslipPdfModel(
      {
        ...input,
        kind: 'salary',
        earnings: [
          { name: '基本給', amount: 250_000, taxable: true },
          { name: '通勤手当', amount: 12_000, taxable: false },
        ],
        // 入れた順がばらばらでも、社会保険料 → 税金 → そのほかに並べ直す
        deductions: [
          { name: '所得税', amount: 5_000 },
          { name: '社宅費', amount: 20_000 },
          { name: '健康保険料', amount: 12_475 },
          { name: '住民税', amount: 10_000 },
          { name: '厚生年金保険料', amount: 23_790 },
        ],
        totals: { gross: 262_000, deduction: 71_265, net: 190_735 },
        attendance: { work_days: 20, overtime_hours: 12.5 },
        taxableTotal: 250_000,
      },
      issuer,
    )
    if (model.format !== 'employment') throw new Error('給与明細書の書式になっていない')
    expect(model.attendance).toEqual([
      { label: '出勤日数', value: '20 日' },
      { label: '残業時間', value: '12.5 時間' },
    ])
    expect(model.earnings[1]).toEqual({ name: '通勤手当（非課税）', amount: '12,000円' })
    expect(model.deductions.map((row) => row.name)).toEqual(['健康保険料', '厚生年金保険料', '所得税', '住民税', '社宅費'])
    expect(model.summary).toEqual([
      { label: '総支給額', value: '262,000円' },
      { label: 'うち非課税', value: '12,000円' },
      { label: '社会保険料の合計', value: '36,265円' },
      { label: '課税対象額', value: '213,735円' },
      { label: '控除合計', value: '71,265円' },
    ])
  })

  it('賞与明細書には勤怠を載せない', () => {
    const model = buildPayslipPdfModel(
      { ...input, kind: 'bonus', attendance: { work_days: 20 } },
      issuer,
    )
    expect(model.format === 'employment' && model.attendance).toEqual([])
  })

  it('正式名称があれば発行者はそちらを使う', () => {
    const model = buildPayslipPdfModel(input, issuer)
    expect(model.issuerLines[0]).toBe('ベータ工業株式会社')
  })

  it('支払日が無ければ「—」にする', () => {
    const model = buildPayslipPdfModel({ ...input, payDate: null }, issuer)
    expect(model.payDateLine).toContain('—')
  })

  it('明細番号は付けない（PDF にも載せない。037）', () => {
    expect('slipNumber' in buildPayslipPdfModel(input, issuer)).toBe(false)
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
