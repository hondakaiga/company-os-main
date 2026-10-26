import { describe, expect, it } from 'vitest'

import {
  buildWorkspaceRows,
  calculationBaseOf,
  canBulkCreate,
  canBulkSend,
  carryOverItems,
  replaceAutoDeductions,
  shiftPayDate,
  type WorkspaceSlip,
} from '@/modules/payslips/domain/bulk'

describe('前回の明細を写す', () => {
  const items = [
    { section: 'earning' as const, name: '基本給', amount: 300000, taxable: true, category: 'pay' as const },
    { section: 'earning' as const, name: '通勤手当', amount: 10000, taxable: false, category: 'commute' as const },
    { section: 'earning' as const, name: '年末調整還付', amount: 5000, taxable: false, category: 'year_end' as const },
    { section: 'deduction' as const, name: '健康保険料', amount: 15000, taxable: true, category: null },
    { section: 'deduction' as const, name: '年末調整徴収', amount: 3000, taxable: true, category: null },
  ]

  it('年末調整の行は写さない。種類が無い古い行は名前から決める', () => {
    const copied = carryOverItems('salary', items)
    expect(copied.map((item) => item.name)).toEqual(['基本給', '通勤手当', '健康保険料'])
    expect(copied[2]!.category).toBe('social')
    expect(copied[1]!.taxable).toBe(false)
    expect('taxable' in copied[2]!).toBe(false)
  })

  it('計算に渡す額: 給与は立替経費を除き、非課税の分を別に。業務委託は税の対象の報酬だけ', () => {
    const salary = calculationBaseOf('salary', [
      { section: 'earning', name: '基本給', amount: 300000, taxable: true, category: 'pay' },
      { section: 'earning', name: '通勤手当', amount: 10000, taxable: false, category: 'commute' },
      { section: 'earning', name: '立替精算', amount: 2000, taxable: false, category: 'reimburse' },
      { section: 'deduction', name: '住民税', amount: 9000 },
    ])
    expect(salary).toEqual({ gross: 310000, commute: 10000 })
    const contract = calculationBaseOf('contract', [
      { section: 'earning', name: '報酬', amount: 100000, taxable: true, category: 'pay' },
      { section: 'earning', name: '交通費', amount: 3000, taxable: false, category: 'reimburse' },
    ])
    expect(contract).toEqual({ gross: 100000, commute: 0 })
  })

  it('自動の名前の行だけ置き換え、手で足した行は残す。名前を変えた保険料は知らせる', () => {
    const { items: next, overlaps } = replaceAutoDeductions(
      [
        { section: 'earning', name: '基本給', amount: 300000, taxable: true },
        { section: 'deduction', name: '健康保険料', amount: 14000 },
        { section: 'deduction', name: '社宅費', amount: 20000 },
        { section: 'deduction', name: '協会けんぽ調整', amount: 500, category: 'social' },
      ],
      [
        { name: '健康保険料', amount: 15000, category: 'social' },
        { name: '所得税', amount: 6000, category: 'income_tax' },
      ],
      'salary',
    )
    expect(next.map((item) => `${item.name}:${item.amount}`)).toEqual([
      '基本給:300000',
      '健康保険料:15000',
      '所得税:6000',
      '社宅費:20000',
      '協会けんぽ調整:500',
    ])
    expect(overlaps).toEqual(['協会けんぽ調整'])
  })

  it('支払日は月の差だけずらし、無い日は月末に寄せる', () => {
    expect(shiftPayDate('2026-10-25', { year: 2026, month: 9 }, { year: 2026, month: 10 })).toBe('2026-11-25')
    expect(shiftPayDate('2026-12-25', { year: 2026, month: 11 }, { year: 2026, month: 12 })).toBe('2027-01-25')
    expect(shiftPayDate('2027-01-31', { year: 2026, month: 12 }, { year: 2027, month: 1 })).toBe('2027-02-28')
    expect(shiftPayDate('2026-10-25', { year: 2026, month: 9 }, { year: 2026, month: 12 })).toBe('2027-01-25')
    expect(shiftPayDate(null, { year: 2026, month: 9 }, { year: 2026, month: 10 })).toBeNull()
  })
})

describe('月の作業台の行', () => {
  const slip = (over: Partial<WorkspaceSlip> & { id: string; memberId: string }): WorkspaceSlip => ({
    kind: 'salary',
    status: 'pending_approval',
    netTotal: 250000,
    payDate: '2026-11-25',
    recipients: ['a@example.com'],
    sendError: null,
    supersededBy: null,
    supersededAt: null,
    correctsPayslipId: null,
    ...over,
  })
  const members = [
    { id: 'm1', name: '佐藤 花子', employeeCode: '002', active: true, employmentType: 'employee' as const },
    { id: 'm2', name: '鈴木 一郎', employeeCode: '001', active: true, employmentType: 'employee' as const },
    { id: 'c1', name: '田中 デザイン', employeeCode: null, active: true, employmentType: 'contractor' as const },
    { id: 'old', name: '退職 太郎', employeeCode: null, active: false, employmentType: 'employee' as const },
  ]

  it('在籍の人は明細が無くても「未作成」の行。賞与と退職した人は明細があるときだけ', () => {
    const rows = buildWorkspaceRows({
      members,
      slips: [slip({ id: 's1', memberId: 'm1' }), slip({ id: 'b1', memberId: 'm1', kind: 'bonus' })],
      previous: new Map([
        ['m2:salary', { label: '2026年9月分', netTotal: 240000 }],
        ['old:salary', { label: '2026年9月分', netTotal: 1 }],
      ]),
    })
    expect(rows.map((row) => `${row.memberId}:${row.kind}:${row.state}`)).toEqual([
      'm2:salary:missing',
      'm1:salary:unsent',
      'c1:contract:missing',
      'm1:bonus:unsent',
    ])
    expect(canBulkCreate(rows[0]!)).toBe(true)
    expect(canBulkCreate(rows[2]!)).toBe(false) // 前回が無い
    expect(canBulkSend(rows[1]!.slip)).toBe(true)
  })

  it('訂正版があれば元の明細の代わりに出す。送った後に破棄して作り直したら新しい方', () => {
    const rows = buildWorkspaceRows({
      members,
      slips: [
        slip({ id: 'orig', memberId: 'm1', status: 'sent', supersededBy: 'fix' }),
        slip({ id: 'fix', memberId: 'm1', correctsPayslipId: 'orig' }),
        slip({ id: 'c-old', memberId: 'c1', kind: 'contract', status: 'discarded' }),
        slip({ id: 'c-new', memberId: 'c1', kind: 'contract', status: 'sent' }),
      ],
      previous: new Map(),
    })
    expect(rows.find((row) => row.memberId === 'm1')?.slip?.id).toBe('fix')
    expect(rows.find((row) => row.memberId === 'c1')?.slip?.id).toBe('c-new')
    // 訂正版の元（送信済み）はまとめて送れない
    expect(canBulkSend(slip({ id: 'x', memberId: 'm1', status: 'sent' }))).toBe(false)
    expect(canBulkSend(slip({ id: 'y', memberId: 'm1', recipients: [] }))).toBe(false)
  })
})
