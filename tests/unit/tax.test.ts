import { describe, expect, it } from 'vitest'

import { divideAndRound, calcLineAmount } from '@/modules/shared/domain/integer-math'
import { calcInvoiceTotals, reducedRateNote, type InvoiceLineInput } from '@/modules/invoices/domain/tax'

describe('divideAndRound', () => {
  it('割り切れる場合はモードによらず同じ商を返す', () => {
    expect(divideAndRound(1000, 100, 'ceil')).toBe(10)
    expect(divideAndRound(1000, 100, 'floor')).toBe(10)
    expect(divideAndRound(1000, 100, 'round')).toBe(10)
  })

  it('切上げ・切捨て・四捨五入が正しい', () => {
    // 266.64
    expect(divideAndRound(26664, 100, 'ceil')).toBe(267)
    expect(divideAndRound(26664, 100, 'floor')).toBe(266)
    expect(divideAndRound(26664, 100, 'round')).toBe(267)

    // 266.4
    expect(divideAndRound(26640, 100, 'round')).toBe(266)

    // ちょうど 0.5
    expect(divideAndRound(5, 10, 'round')).toBe(1)
  })

  it('負の値（値引き）でも数学的な定義どおりに丸める', () => {
    // -1.5
    expect(divideAndRound(-15, 10, 'floor')).toBe(-2)
    expect(divideAndRound(-15, 10, 'ceil')).toBe(-1)
    expect(divideAndRound(-15, 10, 'round')).toBe(-1)
  })

  it('不正な除数を拒否する', () => {
    expect(() => divideAndRound(10, 0, 'ceil')).toThrow(RangeError)
    expect(() => divideAndRound(10, -100, 'ceil')).toThrow(RangeError)
    expect(() => divideAndRound(1.5, 100, 'ceil')).toThrow(RangeError)
  })
})

describe('divideAndRound: 浮動小数点との差分（リグレッション）', () => {
  // 設計提案書 9 章で検証したとおり、現実的な金額範囲では
  // Math.ceil(base * 0.08) と整数演算の結果は一致する。
  // 将来この前提が崩れたら、このテストが先に落ちる。
  //
  // 100 万件を 1 件ずつ expect すると遅すぎるため、
  // 不一致だけを集めて最後に 1 回だけ検証する。
  function findMismatches(rate: 8 | 10, upTo: number): number[] {
    const factor = rate / 100
    const mismatches: number[] = []

    for (let base = 1; base <= upTo; base += 1) {
      if (divideAndRound(base * rate, 100, 'ceil') !== Math.ceil(base * factor)) {
        mismatches.push(base)
        if (mismatches.length >= 5) break // 最初の 5 件あれば原因調査には十分
      }
    }

    return mismatches
  }

  it('1 円〜100 万円で 8% の切上げが浮動小数点計算と一致する', () => {
    expect(findMismatches(8, 1_000_000)).toEqual([])
  })

  it('1 円〜100 万円で 10% の切上げが浮動小数点計算と一致する', () => {
    expect(findMismatches(10, 1_000_000)).toEqual([])
  })
})

describe('calcLineAmount', () => {
  it('行金額は floor(数量 × 単価)', () => {
    expect(calcLineAmount(2, 1000)).toBe(2000)
    expect(calcLineAmount(1.5, 999)).toBe(1498) // 1498.5 → 1498
    expect(calcLineAmount(0.333, 1000)).toBe(333)
  })

  it('値引き（単価マイナス）を扱える', () => {
    expect(calcLineAmount(1, -5000)).toBe(-5000)
  })

  it('小数第 4 位以下の数量を拒否する', () => {
    expect(() => calcLineAmount(1.0001, 1000)).toThrow(RangeError)
  })

  it('小数の単価を拒否する', () => {
    expect(() => calcLineAmount(1, 100.5)).toThrow(RangeError)
  })
})

describe('calcInvoiceTotals', () => {
  const lines: InvoiceLineInput[] = [
    { name: '業務委託費', quantity: 1, unitPrice: 10_000, taxRate: 10 },
    { name: '会議用茶菓子', quantity: 1, unitPrice: 3_333, taxRate: 8 },
  ]

  it('設計提案書の検算例と一致する（tax_round = ceil）', () => {
    const totals = calcInvoiceTotals(lines, 'ceil')

    expect(totals.base10).toBe(10_000)
    expect(totals.tax10).toBe(1_000)
    expect(totals.base8).toBe(3_333)
    expect(totals.tax8).toBe(267) // ceil(266.64)
    expect(totals.total).toBe(14_600)
    expect(totals.hasReducedRate).toBe(true)
  })

  it('端数処理方法を切り替えると 8% の税額だけが変わる', () => {
    expect(calcInvoiceTotals(lines, 'floor').tax8).toBe(266)
    expect(calcInvoiceTotals(lines, 'round').tax8).toBe(267)
    expect(calcInvoiceTotals(lines, 'ceil').tax8).toBe(267)
  })

  it('税率ごとに 1 回だけ端数処理する（行ごとの合算にならない）', () => {
    // 1 円の行を 3 本。行ごとに ceil すると 1+1+1 = 3 円になるが、
    // 正しくは ceil(3 * 0.10) = 1 円。
    const threeOneYenLines: InvoiceLineInput[] = [
      { name: 'A', quantity: 1, unitPrice: 1, taxRate: 10 },
      { name: 'B', quantity: 1, unitPrice: 1, taxRate: 10 },
      { name: 'C', quantity: 1, unitPrice: 1, taxRate: 10 },
    ]

    const totals = calcInvoiceTotals(threeOneYenLines, 'ceil')
    expect(totals.base10).toBe(3)
    expect(totals.tax10).toBe(1)
    expect(totals.total).toBe(4)
  })

  it('税率を省略すると 10% とみなす', () => {
    const totals = calcInvoiceTotals([{ name: 'A', quantity: 1, unitPrice: 1_000 }], 'round')
    expect(totals.base10).toBe(1_000)
    expect(totals.base8).toBe(0)
    expect(totals.lines[0]!.taxRate).toBe(10)
  })

  it('8% 対象がない場合 hasReducedRate は false（PDF の 8% 行を非表示にする）', () => {
    const totals = calcInvoiceTotals([{ name: 'A', quantity: 1, unitPrice: 1_000, taxRate: 10 }], 'ceil')
    expect(totals.hasReducedRate).toBe(false)
    expect(totals.tax8).toBe(0)
    expect(reducedRateNote(totals)).toBeNull()
  })

  it('8% 対象があるとき備考に注記を返す', () => {
    expect(reducedRateNote(calcInvoiceTotals(lines, 'ceil'))).toBe('※は軽減税率対象')
  })

  it('対象外（0%）の行は税額を生まないが合計には含まれる', () => {
    const totals = calcInvoiceTotals(
      [
        { name: '商品', quantity: 1, unitPrice: 1_000, taxRate: 10 },
        { name: '印紙代', quantity: 1, unitPrice: 200, taxRate: 0 },
      ],
      'ceil',
    )

    expect(totals.baseExempt).toBe(200)
    expect(totals.total).toBe(1_000 + 200 + 100)
  })

  it('値引き行を含めても税率ごとに正しく集計する', () => {
    const totals = calcInvoiceTotals(
      [
        { name: '商品', quantity: 1, unitPrice: 10_000, taxRate: 10 },
        { name: '値引き', quantity: 1, unitPrice: -1_000, taxRate: 10 },
      ],
      'ceil',
    )

    expect(totals.base10).toBe(9_000)
    expect(totals.tax10).toBe(900)
    expect(totals.total).toBe(9_900)
  })

  it('行番号は 1 始まりで振られる', () => {
    const totals = calcInvoiceTotals(lines, 'ceil')
    expect(totals.lines.map((l) => l.lineNo)).toEqual([1, 2])
  })
})
