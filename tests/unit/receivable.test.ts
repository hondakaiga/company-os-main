/**
 * 未入金の判定と集計の検査。
 *
 * この画面の数字は「誰にいくら催促するか」を決めるのに使う。
 * 期日超過の判定が 1 日ずれる、取り消した入金が合計に混ざる、
 * 入金済みの請求書が未入金に残る——どれも請求先に迷惑をかける。
 * 境界の日付と合算の規則をここで固定する。
 */

import { describe, expect, it } from 'vitest'

import {
  AGING_BUCKET_LABELS,
  DUE_SOON_DAYS,
  addDays,
  agingBucket,
  daysBetween,
  receivableState,
  receivableStateTone,
  summariseReceivables,
  type Receivable,
} from '@/modules/invoices/domain/receivable'

const TODAY = '2026-10-07'

function receivable(overrides: Partial<Receivable> = {}): Receivable {
  return {
    invoiceId: 'inv-1',
    invoiceNumber: 'INV-2026-0001',
    partnerId: 'p-1',
    partnerName: '株式会社サンプル',
    subject: '9 月分',
    issueDate: '2026-09-30',
    dueDate: '2026-10-31',
    total: 110_000,
    paidTotal: 0,
    outstanding: 110_000,
    lastPaidOn: null,
    paymentCount: 0,
    ...overrides,
  }
}

describe('日付の計算', () => {
  it('月をまたいで日を足せる', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('うるう年の 2 月をまたげる', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01')
  })

  it('年をまたいだ日数の差を求められる', () => {
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1)
    expect(daysBetween('2026-10-07', '2026-10-07')).toBe(0)
    // 期日のほうが後なら負（まだ超過していない）
    expect(daysBetween('2026-10-31', '2026-10-07')).toBe(-24)
  })
})

describe('未入金の状態', () => {
  it('残額が無ければ入金済み（期日を過ぎていても催促しない）', () => {
    const paid = receivable({ dueDate: '2026-09-30', paidTotal: 110_000, outstanding: 0 })
    expect(receivableState(paid, TODAY)).toBe('paid')
  })

  it('期日が今日より前なら期日超過', () => {
    expect(receivableState(receivable({ dueDate: '2026-10-06' }), TODAY)).toBe('overdue')
  })

  it('期日が今日なら、まだ超過ではない', () => {
    // 当日の入金は当日中に確認できないため、当日を超過に数えると必ず誤報が出る
    expect(receivableState(receivable({ dueDate: TODAY }), TODAY)).toBe('due_soon')
  })

  it('期日まで DUE_SOON_DAYS 日ちょうどなら「まもなく期日」', () => {
    const due = addDays(TODAY, DUE_SOON_DAYS)
    expect(receivableState(receivable({ dueDate: due }), TODAY)).toBe('due_soon')
  })

  it('期日まで DUE_SOON_DAYS 日を超えていれば「入金待ち」', () => {
    const due = addDays(TODAY, DUE_SOON_DAYS + 1)
    expect(receivableState(receivable({ dueDate: due }), TODAY)).toBe('open')
  })

  it('状態ごとに色が決まっている（文字と併記する前提）', () => {
    expect(receivableStateTone('overdue')).toBe('red')
    expect(receivableStateTone('due_soon')).toBe('orange')
    expect(receivableStateTone('open')).toBe('blue')
    expect(receivableStateTone('paid')).toBe('green')
  })
})

describe('滞留の区分', () => {
  it('期日前と当日は「期日前」', () => {
    expect(agingBucket('2026-10-31', TODAY)).toBe('not_due')
    expect(agingBucket(TODAY, TODAY)).toBe('not_due')
  })

  it('1 日超過から 30 日超過まで', () => {
    expect(agingBucket(addDays(TODAY, -1), TODAY)).toBe('d1_30')
    expect(agingBucket(addDays(TODAY, -30), TODAY)).toBe('d1_30')
  })

  it('31 日から 60 日', () => {
    expect(agingBucket(addDays(TODAY, -31), TODAY)).toBe('d31_60')
    expect(agingBucket(addDays(TODAY, -60), TODAY)).toBe('d31_60')
  })

  it('61 日以上', () => {
    expect(agingBucket(addDays(TODAY, -61), TODAY)).toBe('d61_plus')
    expect(agingBucket('2024-01-01', TODAY)).toBe('d61_plus')
  })

  it('区分には必ず日本語の名前がある', () => {
    for (const label of Object.values(AGING_BUCKET_LABELS)) {
      expect(label).not.toBe('')
    }
  })
})

describe('未入金の集計', () => {
  it('入金済みの請求書は一覧にも合計にも入らない', () => {
    const summary = summariseReceivables(
      [
        receivable({ invoiceId: 'a', outstanding: 0, paidTotal: 110_000 }),
        receivable({ invoiceId: 'b', outstanding: 50_000, paidTotal: 60_000 }),
      ],
      TODAY,
    )

    expect(summary.open.map((row) => row.invoiceId)).toEqual(['b'])
    expect(summary.outstandingTotal).toBe(50_000)
    expect(summary.outstandingCount).toBe(1)
  })

  it('期日の古い順に並ぶ', () => {
    const summary = summariseReceivables(
      [
        receivable({ invoiceId: 'c', dueDate: '2026-12-31' }),
        receivable({ invoiceId: 'a', dueDate: '2026-08-31' }),
        receivable({ invoiceId: 'b', dueDate: '2026-10-31' }),
      ],
      TODAY,
    )

    expect(summary.open.map((row) => row.invoiceId)).toEqual(['a', 'b', 'c'])
  })

  it('期日超過とまもなく期日は別々に数える（重ならない）', () => {
    const summary = summariseReceivables(
      [
        receivable({ invoiceId: 'a', dueDate: addDays(TODAY, -5), outstanding: 10_000 }),
        receivable({ invoiceId: 'b', dueDate: addDays(TODAY, 3), outstanding: 20_000 }),
        receivable({ invoiceId: 'c', dueDate: addDays(TODAY, 60), outstanding: 30_000 }),
      ],
      TODAY,
    )

    expect(summary.overdueTotal).toBe(10_000)
    expect(summary.overdueCount).toBe(1)
    expect(summary.dueSoonTotal).toBe(20_000)
    expect(summary.dueSoonCount).toBe(1)
    expect(summary.outstandingTotal).toBe(60_000)
  })

  it('滞留の区分の合計は未入金の合計と一致する（取りこぼしも二重計上もない）', () => {
    const rows = [
      receivable({ invoiceId: 'a', dueDate: addDays(TODAY, 10), outstanding: 1_000 }),
      receivable({ invoiceId: 'b', dueDate: addDays(TODAY, -2), outstanding: 2_000 }),
      receivable({ invoiceId: 'c', dueDate: addDays(TODAY, -45), outstanding: 4_000 }),
      receivable({ invoiceId: 'd', dueDate: addDays(TODAY, -200), outstanding: 8_000 }),
      receivable({ invoiceId: 'e', dueDate: addDays(TODAY, -200), outstanding: 0, paidTotal: 9 }),
    ]
    const summary = summariseReceivables(rows, TODAY)

    const bucketTotal = Object.values(summary.aging).reduce((sum, row) => sum + row.amount, 0)
    const bucketCount = Object.values(summary.aging).reduce((sum, row) => sum + row.count, 0)

    expect(bucketTotal).toBe(summary.outstandingTotal)
    expect(bucketCount).toBe(summary.outstandingCount)
    expect(summary.aging.d1_30.amount).toBe(2_000)
    expect(summary.aging.d31_60.amount).toBe(4_000)
    expect(summary.aging.d61_plus.amount).toBe(8_000)
    expect(summary.aging.not_due.amount).toBe(1_000)
  })

  it('取引先ごとの合計も未入金の合計と一致する', () => {
    const rows = [
      receivable({ invoiceId: 'a', partnerId: 'p1', outstanding: 1_000 }),
      receivable({ invoiceId: 'b', partnerId: 'p1', outstanding: 2_000 }),
      receivable({ invoiceId: 'c', partnerId: 'p2', outstanding: 7_000 }),
    ]
    const summary = summariseReceivables(rows, TODAY)

    const partnerTotal = summary.byPartner.reduce((sum, row) => sum + row.outstanding, 0)
    expect(partnerTotal).toBe(summary.outstandingTotal)
    // 滞留額の大きい順
    expect(summary.byPartner.map((row) => row.partnerId)).toEqual(['p2', 'p1'])
    expect(summary.byPartner[1]?.invoiceCount).toBe(2)
  })

  it('取引先の「いちばん古い期日」と超過日数が正しい', () => {
    const summary = summariseReceivables(
      [
        receivable({ invoiceId: 'a', partnerId: 'p1', dueDate: addDays(TODAY, -10) }),
        receivable({ invoiceId: 'b', partnerId: 'p1', dueDate: addDays(TODAY, -40) }),
        receivable({ invoiceId: 'c', partnerId: 'p1', dueDate: addDays(TODAY, 5) }),
      ],
      TODAY,
    )

    const partner = summary.byPartner[0]
    expect(partner?.oldestDueDate).toBe(addDays(TODAY, -40))
    expect(partner?.oldestOverdueDays).toBe(40)
    expect(partner?.overdueCount).toBe(2)
  })

  it('期日前しか残っていない取引先の超過日数は 0', () => {
    const summary = summariseReceivables(
      [receivable({ partnerId: 'p1', dueDate: addDays(TODAY, 20) })],
      TODAY,
    )

    expect(summary.byPartner[0]?.oldestOverdueDays).toBe(0)
    expect(summary.byPartner[0]?.overdueOutstanding).toBe(0)
  })

  it('1 件も無ければ、すべて 0 になる（画面が壊れない）', () => {
    const summary = summariseReceivables([], TODAY)

    expect(summary.outstandingTotal).toBe(0)
    expect(summary.outstandingCount).toBe(0)
    expect(summary.overdueCount).toBe(0)
    expect(summary.byPartner).toEqual([])
    expect(Object.values(summary.aging).every((row) => row.amount === 0)).toBe(true)
  })
})
