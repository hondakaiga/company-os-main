/**
 * 月次集計の検査。
 *
 * ここが狂うと、税理士へ渡す数字と実際の支出が食い違う。
 * 特に「振込額（個人立替）」に法人カードが混ざると、
 * 会社が払わなくてよい額を振り込むことになる。
 */

import { describe, expect, it } from 'vitest'

import {
  summariseMonth,
  toCsv,
  type SummaryExpense,
} from '@/modules/expenses/domain/monthly-summary'

function expense(overrides: Partial<SummaryExpense> = {}): SummaryExpense {
  return {
    amount: 1000,
    paymentMethod: 'personal_advance',
    taxRateType: 'rate_10',
    hasReceipt: true,
    isTransport: false,
    categoryName: '消耗品費',
    categoryIsUnknown: false,
    payerName: '本田',
    ...overrides,
  }
}

describe('summariseMonth', () => {
  it('合計は全件、立替合計は個人立替のみ', () => {
    const summary = summariseMonth([
      expense({ amount: 1000, paymentMethod: 'personal_advance' }),
      expense({ amount: 2000, paymentMethod: 'corporate_card' }),
      expense({ amount: 400, paymentMethod: 'petty_cash' }),
    ])

    expect(summary.total).toEqual({ label: '合計', amount: 3400, count: 3 })
    expect(summary.settlement.amount).toBe(1000)
    expect(summary.settlement.count).toBe(1)
  })

  it('立替者別に法人カードを混ぜない（混ぜると振込額が過大になる）', () => {
    const summary = summariseMonth([
      expense({ amount: 1000, paymentMethod: 'personal_advance', payerName: '本田' }),
      expense({ amount: 9000, paymentMethod: 'corporate_card', payerName: '本田' }),
    ])

    expect(summary.byPayer).toEqual([{ label: '本田', amount: 1000, count: 1 }])
  })

  it('同じ立替者は 1 行にまとめる', () => {
    const summary = summariseMonth([
      expense({ amount: 1000, payerName: '本田' }),
      expense({ amount: 500, payerName: '本田' }),
      expense({ amount: 300, payerName: '山田' }),
    ])

    expect(summary.byPayer).toEqual([
      { label: '本田', amount: 1500, count: 2 },
      { label: '山田', amount: 300, count: 1 },
    ])
  })

  it('勘定科目は金額の大きい順に並べる', () => {
    const summary = summariseMonth([
      expense({ amount: 100, categoryName: '通信費' }),
      expense({ amount: 900, categoryName: '旅費交通費' }),
      expense({ amount: 500, categoryName: '消耗品費' }),
    ])

    expect(summary.byCategory.map((row) => row.label)).toEqual([
      '旅費交通費',
      '消耗品費',
      '通信費',
    ])
  })

  it('同額なら名前順に固定する（開き直すたび順序が変わらないように）', () => {
    const first = summariseMonth([
      expense({ amount: 500, categoryName: '通信費' }),
      expense({ amount: 500, categoryName: '会議費' }),
    ])
    const second = summariseMonth([
      expense({ amount: 500, categoryName: '会議費' }),
      expense({ amount: 500, categoryName: '通信費' }),
    ])

    expect(first.byCategory).toEqual(second.byCategory)
  })

  it('支払方法は該当 0 件でも行を残す', () => {
    const summary = summariseMonth([expense({ paymentMethod: 'personal_advance' })])

    expect(summary.byPaymentMethod).toEqual([
      { label: '個人立替', amount: 1000, count: 1 },
      { label: '法人カード', amount: 0, count: 0 },
      { label: '現金（小口）', amount: 0, count: 0 },
    ])
  })

  it('税率は該当 0 件でも行を残し、表示名に直す', () => {
    const summary = summariseMonth([expense({ taxRateType: 'rate_8', amount: 216 })])

    expect(summary.byTaxRate).toEqual([
      { label: '10%', amount: 0, count: 0 },
      { label: '8%（軽減税率）', amount: 216, count: 1 },
      { label: '対象外', amount: 0, count: 0 },
      { label: '不明', amount: 0, count: 0 },
    ])
  })

  it('要確認を数える', () => {
    const summary = summariseMonth([
      expense({ categoryIsUnknown: true }),
      expense({ taxRateType: 'unknown' }),
      expense({ hasReceipt: false }),
      expense({ categoryIsUnknown: true, taxRateType: 'unknown', hasReceipt: false }),
    ])

    expect(summary.review).toEqual({ unknownCategory: 2, unknownTaxRate: 2, noReceipt: 2 })
  })

  it('1 件も無ければすべて 0 で返す（例外にしない）', () => {
    const summary = summariseMonth([])

    expect(summary.total).toEqual({ label: '合計', amount: 0, count: 0 })
    expect(summary.byCategory).toEqual([])
    expect(summary.byPayer).toEqual([])
    expect(summary.review).toEqual({ unknownCategory: 0, unknownTaxRate: 0, noReceipt: 0 })
  })

  it('勘定科目名が __proto__ でも壊れない', () => {
    const summary = summariseMonth([expense({ categoryName: '__proto__', amount: 700 })])

    expect(summary.byCategory).toEqual([{ label: '__proto__', amount: 700, count: 1 }])
  })
})

describe('toCsv', () => {
  it('Excel が UTF-8 と判断できるよう BOM を付ける', () => {
    expect(toCsv(summariseMonth([]), '2026-08').startsWith('﻿')).toBe(true)
  })

  it('見出しと対象月の行を含める', () => {
    const csv = toCsv(summariseMonth([expense({ amount: 1234 })]), '2026-08')
    const lines = csv.replace('﻿', '').split('\r\n')

    expect(lines[0]).toBe('"区分","項目","金額","件数"')
    expect(lines[1]).toBe('"対象月","2026-08","1234","1"')
  })

  it('引用符を含む名前を壊さない', () => {
    const csv = toCsv(summariseMonth([expense({ categoryName: '会議"費' })]), '2026-08')

    expect(csv).toContain('"会議""費"')
  })

  it('= で始まる名前を数式として実行させない', () => {
    const csv = toCsv(summariseMonth([expense({ payerName: '=1+1' })]), '2026-08')

    expect(csv).toContain(`"'=1+1"`)
  })

  it('要確認は件数だけを出す', () => {
    const csv = toCsv(summariseMonth([expense({ hasReceipt: false })]), '2026-08')

    expect(csv).toContain('"要確認","領収書「なし」","0","1"')
  })
})

describe('領収書なしの要確認（交通費）', () => {
  it('交通費の領収書なしは要確認に数えない。30,000 円を超える日は数える', () => {
    const summary = summariseMonth([
      expense({ hasReceipt: false, isTransport: true, amount: 640 }),
      expense({ hasReceipt: false, isTransport: true, amount: 30_001 }),
      expense({ hasReceipt: false, isTransport: false }),
    ])
    expect(summary.review.noReceipt).toBe(2)
  })
})
