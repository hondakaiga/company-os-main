import { describe, expect, it } from 'vitest'

import {
  buildExpenseSheetValues,
  EXPENSE_SHEET_HEADER,
  formatTimestamp,
  neutralizeFormula,
  type ExpenseSheetRow,
} from '@/modules/sheets/domain/expense-sheet'

function row(overrides: Partial<ExpenseSheetRow> = {}): ExpenseSheetRow {
  return {
    usedOn: '2026-08-27',
    payerName: '山田太郎',
    paymentMethodLabel: '個人立替',
    categoryName: '旅費交通費',
    partnerName: '株式会社サンプル',
    amount: 14280,
    taxRateLabel: '10%',
    hasReceipt: true,
    statusLabel: '承認済み（返金待ち）',
    description: '東京出張',
    note: null,
    submittedAt: '2026-08-28T01:30:00Z',
    approvedAt: null,
    ...overrides,
  }
}

describe('buildExpenseSheetValues', () => {
  it('1 行目は見出し', () => {
    const values = buildExpenseSheetValues([])
    expect(values).toEqual([[...EXPENSE_SHEET_HEADER]])
  })

  it('列数が見出しと一致する', () => {
    const values = buildExpenseSheetValues([row()])
    expect(values[1]).toHaveLength(EXPENSE_SHEET_HEADER.length)
  })

  it('金額は数値のまま書く（シート上で集計できるようにする）', () => {
    const values = buildExpenseSheetValues([row({ amount: 14280 })])
    expect(values[1]?.[5]).toBe(14280)
    expect(typeof values[1]?.[5]).toBe('number')
  })

  it('領収書の有無を日本語にする', () => {
    expect(buildExpenseSheetValues([row({ hasReceipt: true })])[1]?.[7]).toBe('あり')
    expect(buildExpenseSheetValues([row({ hasReceipt: false })])[1]?.[7]).toBe('なし')
  })

  it('null の項目は空文字にする（"null" と表示しない）', () => {
    const values = buildExpenseSheetValues([
      row({ usedOn: null, partnerName: null, note: null, approvedAt: null }),
    ])

    expect(values[1]?.[0]).toBe('')
    expect(values[1]?.[4]).toBe('')
    expect(values[1]?.[10]).toBe('')
    expect(values[1]?.[12]).toBe('')
  })
})

describe('formatTimestamp: 経理担当者が読める形にする', () => {
  it('UTC を日本時間に直す', () => {
    // 2026-08-28T01:30:00Z = JST 10:30
    expect(formatTimestamp('2026-08-28T01:30:00Z')).toBe('2026-08-28 10:30')
  })

  it('日付をまたぐ変換を正しく行う', () => {
    // 2026-08-27T15:00:00Z = JST 8/28 00:00
    expect(formatTimestamp('2026-08-27T15:00:00Z')).toBe('2026-08-28 00:00')
  })

  it('null と壊れた値は空文字', () => {
    expect(formatTimestamp(null)).toBe('')
    expect(formatTimestamp('こわれている')).toBe('')
  })
})

describe('neutralizeFormula: 利用者の入力を数式として解釈させない', () => {
  it('= + - @ で始まる文字列を無害化する', () => {
    expect(neutralizeFormula('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)")
    expect(neutralizeFormula('+1')).toBe("'+1")
    expect(neutralizeFormula('-1')).toBe("'-1")
    expect(neutralizeFormula('@name')).toBe("'@name")
  })

  it('通常の文字列はそのまま', () => {
    expect(neutralizeFormula('株式会社サンプル')).toBe('株式会社サンプル')
    expect(neutralizeFormula('8月分業務委託')).toBe('8月分業務委託')
  })

  it('取引先名・摘要・備考に適用される', () => {
    const values = buildExpenseSheetValues([
      row({ partnerName: '=cmd', description: '@危険', note: '-1' }),
    ])

    expect(values[1]?.[4]).toBe("'=cmd")
    expect(values[1]?.[9]).toBe("'@危険")
    expect(values[1]?.[10]).toBe("'-1")
  })
})
