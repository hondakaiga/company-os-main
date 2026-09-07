import { describe, expect, it } from 'vitest'

import {
  describeReview,
  matchCategory,
  normaliseAmount,
  normaliseConfidence,
  normaliseDate,
  normaliseExtraction,
  normaliseTaxRate,
  reviewFlags,
  type CategoryChoice,
} from '@/modules/ai/domain/extraction'
import { parseJsonObject } from '@/modules/ai/receipt-extract'

describe('normaliseDate', () => {
  it('さまざまな形式を YYYY-MM-DD に揃える', () => {
    expect(normaliseDate('2026-09-05')).toBe('2026-09-05')
    expect(normaliseDate('2026/09/05')).toBe('2026-09-05')
    expect(normaliseDate('2026/9/5')).toBe('2026-09-05')
    expect(normaliseDate('2026.9.5')).toBe('2026-09-05')
    expect(normaliseDate('2026年9月5日')).toBe('2026-09-05')
  })

  it('和暦を西暦に変換する', () => {
    expect(normaliseDate('令和8年9月5日')).toBe('2026-09-05')
    expect(normaliseDate('平成31年4月30日')).toBe('2019-04-30')
  })

  it('全角数字を扱える', () => {
    expect(normaliseDate('２０２６年９月５日')).toBe('2026-09-05')
  })

  it('存在しない日付を捨てる', () => {
    expect(normaliseDate('2026-02-30')).toBeNull()
    expect(normaliseDate('2026-13-01')).toBeNull()
    expect(normaliseDate('2026-09-00')).toBeNull()
  })

  it('うるう年を正しく扱う', () => {
    expect(normaliseDate('2028-02-29')).toBe('2028-02-29')
    expect(normaliseDate('2027-02-29')).toBeNull()
  })

  it('現実的でない年を捨てる', () => {
    expect(normaliseDate('1926-09-05')).toBeNull()
    expect(normaliseDate('2999-09-05')).toBeNull()
  })

  it('解釈できない値は捨てる（推測で埋めない）', () => {
    expect(normaliseDate('先月ごろ')).toBeNull()
    expect(normaliseDate('')).toBeNull()
    expect(normaliseDate(null)).toBeNull()
    expect(normaliseDate(12345)).toBeNull()
  })
})

describe('normaliseAmount', () => {
  it('数値をそのまま受け入れる', () => {
    expect(normaliseAmount(14280)).toBe(14280)
  })

  it('カンマ・円記号・全角を正規化する', () => {
    expect(normaliseAmount('14,280')).toBe(14280)
    expect(normaliseAmount('¥14,280')).toBe(14280)
    expect(normaliseAmount('14280円')).toBe(14280)
    expect(normaliseAmount('１４２８０')).toBe(14280)
    expect(normaliseAmount(' 14 280 ')).toBe(14280)
  })

  it('小数は捨てる（AI が桁を誤読した可能性があるため丸めない）', () => {
    expect(normaliseAmount('14280.5')).toBeNull()
    expect(normaliseAmount(14280.5)).toBeNull()
  })

  it('0 以下を捨てる', () => {
    expect(normaliseAmount(0)).toBeNull()
    expect(normaliseAmount(-100)).toBeNull()
  })

  it('現実的でない金額を捨てる', () => {
    expect(normaliseAmount(100_000_000)).toBe(100_000_000)
    expect(normaliseAmount(100_000_001)).toBeNull()
  })

  it('解釈できない値は捨てる', () => {
    expect(normaliseAmount('約14000円')).toBeNull()
    expect(normaliseAmount('不明')).toBeNull()
    expect(normaliseAmount(null)).toBeNull()
  })
})

describe('normaliseTaxRate', () => {
  it('数値と文字列の両方を扱う', () => {
    expect(normaliseTaxRate(10)).toBe('rate_10')
    expect(normaliseTaxRate('10')).toBe('rate_10')
    expect(normaliseTaxRate('10%')).toBe('rate_10')
    expect(normaliseTaxRate(8)).toBe('rate_8')
    expect(normaliseTaxRate('8%')).toBe('rate_8')
    expect(normaliseTaxRate(0)).toBe('exempt')
    expect(normaliseTaxRate('対象外')).toBe('exempt')
  })

  it('判断がつかなければ null（勝手に 10% を入れない）', () => {
    // 勝手に 10% を入れると、軽減税率の取引が 10% で申請されてしまう
    expect(normaliseTaxRate(null)).toBeNull()
    expect(normaliseTaxRate(undefined)).toBeNull()
    expect(normaliseTaxRate('5%')).toBeNull()
    expect(normaliseTaxRate('たぶん10%')).toBeNull()
  })

  it('明示的な「不明」は不明として扱う', () => {
    expect(normaliseTaxRate('不明')).toBe('unknown')
  })
})

describe('normaliseConfidence', () => {
  it('0〜1 に収める', () => {
    expect(normaliseConfidence(0.97)).toBe(0.97)
    expect(normaliseConfidence(1.5)).toBe(1)
    expect(normaliseConfidence(-0.5)).toBe(0)
  })

  it('読み取れなければ 0（＝要確認）にする', () => {
    expect(normaliseConfidence('high')).toBe(0)
    expect(normaliseConfidence(null)).toBe(0)
    expect(normaliseConfidence(undefined)).toBe(0)
  })

  it('文字列の数値は受け入れる', () => {
    expect(normaliseConfidence('0.9')).toBe(0.9)
  })
})

describe('normaliseExtraction', () => {
  it('要件 9-2 の出力例を正規化できる', () => {
    const result = normaliseExtraction({
      date: '2026-09-05',
      merchant: 'JR東海',
      amount: 14280,
      tax_rate: 10,
      category_hint: '旅費交通費',
      confidence: 0.97,
    })

    expect(result).toEqual({
      usedOn: '2026-09-05',
      merchant: 'JR東海',
      amount: 14280,
      taxRateType: 'rate_10',
      categoryHint: '旅費交通費',
      confidence: 0.97,
    })
  })

  it('壊れた項目だけを捨て、読めた項目は残す', () => {
    const result = normaliseExtraction({
      date: 'よくわからない',
      merchant: '  スターバックス  ',
      amount: '1,200',
      tax_rate: 8,
      category_hint: null,
      confidence: 0.6,
    })

    expect(result.usedOn).toBeNull()
    expect(result.merchant).toBe('スターバックス')
    expect(result.amount).toBe(1200)
    expect(result.taxRateType).toBe('rate_8')
    expect(result.categoryHint).toBeNull()
  })

  it('空の応答でも落ちない', () => {
    const result = normaliseExtraction({})

    expect(result.usedOn).toBeNull()
    expect(result.amount).toBeNull()
    expect(result.confidence).toBe(0)
  })

  it('長すぎる文字列を切り詰める', () => {
    const result = normaliseExtraction({ merchant: 'あ'.repeat(500) })
    expect(result.merchant?.length).toBe(100)
  })
})

describe('matchCategory: あいまい一致をしない', () => {
  const categories: CategoryChoice[] = [
    { id: 'c1', code: 'travel', name: '旅費交通費', isActive: true },
    { id: 'c2', code: 'meeting', name: '会議費', isActive: true },
    { id: 'c3', code: 'old', name: '廃止された科目', isActive: false },
  ]

  it('名前の完全一致で対応づける', () => {
    expect(matchCategory('旅費交通費', categories)?.id).toBe('c1')
  })

  it('空白や括弧の表記ゆれは吸収する', () => {
    expect(matchCategory(' 旅費 交通費 ', categories)?.id).toBe('c1')
  })

  it('英語コードでも対応づける', () => {
    expect(matchCategory('travel', categories)?.id).toBe('c1')
  })

  it('部分一致では対応づけない（別科目への誤割当を防ぐ）', () => {
    expect(matchCategory('旅費', categories)).toBeNull()
    expect(matchCategory('交通費', categories)).toBeNull()
  })

  it('無効な科目には対応づけない', () => {
    expect(matchCategory('廃止された科目', categories)).toBeNull()
  })

  it('候補が無ければ null', () => {
    expect(matchCategory(null, categories)).toBeNull()
    expect(matchCategory('存在しない科目', categories)).toBeNull()
    expect(matchCategory('旅費交通費', [])).toBeNull()
  })
})

describe('reviewFlags: 人間の確認が必要な項目', () => {
  const complete = {
    usedOn: '2026-09-05',
    merchant: 'JR東海',
    amount: 14280,
    taxRateType: 'rate_10' as const,
    categoryHint: '旅費交通費',
    confidence: 0.97,
  }

  it('金額は信頼度に関係なく必ず確認対象', () => {
    expect(reviewFlags(complete, 0.85).amountNeedsConfirmation).toBe(true)
    expect(reviewFlags({ ...complete, confidence: 1 }, 0.5).amountNeedsConfirmation).toBe(true)
  })

  it('信頼度が閾値未満なら要確認になる', () => {
    expect(reviewFlags({ ...complete, confidence: 0.8 }, 0.85).lowConfidence).toBe(true)
    expect(reviewFlags({ ...complete, confidence: 0.9 }, 0.85).lowConfidence).toBe(false)
  })

  it('閾値ちょうどは要確認にしない（境界値）', () => {
    expect(reviewFlags({ ...complete, confidence: 0.85 }, 0.85).lowConfidence).toBe(false)
  })

  it('読み取れなかった項目を列挙する', () => {
    const flags = reviewFlags(
      { ...complete, usedOn: null, amount: null, taxRateType: null, merchant: null },
      0.85,
    )

    expect(flags.missingFields).toEqual(['使用日', '金額', '税率', '店舗名'])
  })

  it('すべて読めていれば未読取項目は無い', () => {
    expect(reviewFlags(complete, 0.85).missingFields).toEqual([])
  })
})

describe('describeReview: 何を確認すればよいか伝える', () => {
  const extraction = {
    usedOn: null,
    merchant: 'JR東海',
    amount: 14280,
    taxRateType: 'rate_10' as const,
    categoryHint: null,
    confidence: 0.4,
  }

  it('金額の照合は必ず案内する', () => {
    const messages = describeReview(reviewFlags(extraction, 0.85), extraction)
    expect(messages.some((message) => message.includes('金額は必ず'))).toBe(true)
  })

  it('信頼度が低い場合は割合を示す', () => {
    const messages = describeReview(reviewFlags(extraction, 0.85), extraction)
    expect(messages.some((message) => message.includes('40%'))).toBe(true)
  })

  it('読み取れなかった項目を名指しする', () => {
    const messages = describeReview(reviewFlags(extraction, 0.85), extraction)
    expect(messages.some((message) => message.includes('使用日'))).toBe(true)
  })
})

describe('parseJsonObject: モデルの応答から JSON を取り出す', () => {
  it('素の JSON を読める', () => {
    expect(parseJsonObject('{"amount": 100}')).toEqual({ amount: 100 })
  })

  it('前置きが付いていても取り出せる', () => {
    expect(parseJsonObject('はい、読み取りました。\n{"amount": 100}\n以上です。')).toEqual({
      amount: 100,
    })
  })

  it('コードブロックで囲まれていても取り出せる', () => {
    expect(parseJsonObject('```json\n{"amount": 100}\n```')).toEqual({ amount: 100 })
  })

  it('JSON でなければ null', () => {
    expect(parseJsonObject('読み取れませんでした')).toBeNull()
    expect(parseJsonObject('')).toBeNull()
  })

  it('配列は受け入れない（オブジェクトを期待している）', () => {
    expect(parseJsonObject('[1,2,3]')).toBeNull()
  })
})
