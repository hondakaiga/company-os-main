import { describe, expect, it } from 'vitest'

import { formatParseErrors, parseInvoiceItems, parseItemRows } from '@/modules/invoices/domain/parse-items'

function expectOk(text: string) {
  const result = parseInvoiceItems(text)
  if (!result.ok) throw new Error(`expected ok, got errors:\n${formatParseErrors(result.errors)}`)
  return result.items
}

describe('parseInvoiceItems', () => {
  it('基本形をパースする', () => {
    expect(expectOk('業務委託費,1,300000,10')).toEqual([
      { name: '業務委託費', quantity: 1, unitPrice: 300_000, taxRate: 10 },
    ])
  })

  it('税率を省略すると 10 になる', () => {
    expect(expectOk('業務委託費,1,300000')).toEqual([
      { name: '業務委託費', quantity: 1, unitPrice: 300_000, taxRate: 10 },
    ])
  })

  it('軽減税率 8 を認識する', () => {
    expect(expectOk('お茶菓子,2,500,8')[0]!.taxRate).toBe(8)
  })

  it('品目名にカンマが含まれても壊れない', () => {
    expect(expectOk('A社,B部門向け,2,1000,10')).toEqual([
      { name: 'A社,B部門向け', quantity: 2, unitPrice: 1_000, taxRate: 10 },
    ])
  })

  it('要素が 3 つのときは右端を税率とみなさない', () => {
    // 「品目,2,10」の 10 は単価であって税率ではない
    expect(expectOk('品目,2,10')).toEqual([
      { name: '品目', quantity: 2, unitPrice: 10, taxRate: 10 },
    ])
  })

  it('要素が 4 つでも右端が 8/10 以外なら税率とみなさない', () => {
    expect(expectOk('A,B,2,1000')).toEqual([
      { name: 'A,B', quantity: 2, unitPrice: 1_000, taxRate: 10 },
    ])
  })

  it('値引きは単価をマイナスで表現する', () => {
    expect(expectOk('特別値引き,1,-50000,10')[0]!.unitPrice).toBe(-50_000)
  })

  it('全角数字・全角カンマ・「円」「¥」を正規化する', () => {
    expect(expectOk('デザイン費，１，１００００円，１０')).toEqual([
      { name: 'デザイン費', quantity: 1, unitPrice: 10_000, taxRate: 10 },
    ])
    expect(expectOk('印刷費,1,¥5000')[0]!.unitPrice).toBe(5_000)
  })

  it('小数の数量を扱える', () => {
    expect(expectOk('作業,1.5,10000')[0]!.quantity).toBe(1.5)
  })

  it('複数行と空行を扱える', () => {
    const items = expectOk('A,1,1000\n\nB,2,2000,8\n')
    expect(items).toHaveLength(2)
    expect(items[1]!.taxRate).toBe(8)
  })

  it('前後の空白を落とす', () => {
    expect(expectOk('  業務委託費  , 1 , 300000 ')[0]!.name).toBe('業務委託費')
  })

  it('数値化できない行は行番号付きのエラーになる', () => {
    const result = parseInvoiceItems('A,1,1000\nB,いくつか,2000')
    expect(result.ok).toBe(false)
    if (result.ok) return

    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]!.lineNo).toBe(2)
    expect(formatParseErrors(result.errors)).toContain('2 行目')
  })

  it('要素が足りない行を拒否する', () => {
    const result = parseInvoiceItems('品目名だけ')
    expect(result.ok).toBe(false)
  })

  it('数量が 0 以下の行を拒否する', () => {
    expect(parseInvoiceItems('A,0,1000').ok).toBe(false)
    expect(parseInvoiceItems('A,-1,1000').ok).toBe(false)
  })

  it('品目名が空の行を拒否する', () => {
    expect(parseInvoiceItems(' ,1,1000').ok).toBe(false)
  })

  it('小数の単価を拒否する', () => {
    expect(parseInvoiceItems('A,1,1000.5').ok).toBe(false)
  })

  it('空のテキストを拒否する（PDF を生成させない）', () => {
    expect(parseInvoiceItems('').ok).toBe(false)
    expect(parseInvoiceItems('\n\n').ok).toBe(false)
  })

  it('エラーがある場合は 1 件でも items を返さない', () => {
    const result = parseInvoiceItems('A,1,1000\nB,x,2000\nC,3,3000')
    expect(result.ok).toBe(false)
  })
})

describe('表形式の明細（parseItemRows）', () => {
  it('空の行を無視し、全角数字や円記号を正規化する', () => {
    const result = parseItemRows([
      { name: '業務委託費', quantity: '１', unitPrice: '¥300,000', taxRate: '10' },
      { name: '', quantity: '', unitPrice: '', taxRate: '10' },
      { name: '軽減税率の品目', quantity: '2', unitPrice: '1000円', taxRate: '8' },
      { name: '立替金', quantity: '', unitPrice: '5000', taxRate: '0' },
    ])
    expect(result).toEqual({
      ok: true,
      items: [
        { name: '業務委託費', quantity: 1, unitPrice: 300000, taxRate: 10 },
        { name: '軽減税率の品目', quantity: 2, unitPrice: 1000, taxRate: 8 },
        { name: '立替金', quantity: 1, unitPrice: 5000, taxRate: 0 },
      ],
    })
  })

  it('誤りは表の行番号付きで返す', () => {
    const result = parseItemRows([
      { name: '正しい行', quantity: '1', unitPrice: '100', taxRate: '10' },
      { name: '単価が変', quantity: '1', unitPrice: '百円', taxRate: '10' },
      { name: '税率が変', quantity: '1', unitPrice: '100', taxRate: '5' },
    ])
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.map((e) => e.lineNo)).toEqual([2, 3])
  })
})
