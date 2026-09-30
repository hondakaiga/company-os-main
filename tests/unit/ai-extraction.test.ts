import { describe, expect, it } from 'vitest'

import {
  describeReview,
  normaliseAmount,
  normaliseConfidence,
  normaliseDate,
  normaliseExtraction,
  reviewFlags,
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
  it('日付と金額を正規化する', () => {
    const result = normaliseExtraction({ date: '2026-09-05', amount: 14280, confidence: 0.97 })

    expect(result).toEqual({ usedOn: '2026-09-05', amount: 14280, confidence: 0.97 })
  })

  it('壊れた項目だけを捨て、読めた項目は残す', () => {
    const result = normaliseExtraction({ date: 'よくわからない', amount: '1,200', confidence: 0.6 })

    expect(result.usedOn).toBeNull()
    expect(result.amount).toBe(1200)
  })

  it('空の応答でも落ちない', () => {
    const result = normaliseExtraction({})

    expect(result.usedOn).toBeNull()
    expect(result.amount).toBeNull()
    expect(result.confidence).toBe(0)
  })

  it('AI に店舗名・税率・勘定科目を推測させない', () => {
    // 余分な項目を返してきても取り込まない（誤った値が経理の記録に残らないように）
    const result = normaliseExtraction({
      date: '2026-09-05',
      amount: 1000,
      confidence: 0.9,
      merchant: 'JR東海',
      tax_rate: 10,
      category_hint: '旅費交通費',
    } as Record<string, unknown>)

    expect(Object.keys(result).sort()).toEqual(['amount', 'confidence', 'usedOn'])
  })
})


describe('reviewFlags: 人間の確認が必要な項目', () => {
  const complete = { usedOn: '2026-09-05', amount: 14280, confidence: 0.97 }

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
    const flags = reviewFlags({ ...complete, usedOn: null, amount: null }, 0.85)
    expect(flags.missingFields).toEqual(['使用日', '金額'])
  })

  it('すべて読めていれば未読取項目は無い', () => {
    expect(reviewFlags(complete, 0.85).missingFields).toEqual([])
  })
})

describe('describeReview: 何を確認すればよいか伝える', () => {
  const extraction = { usedOn: null, amount: 14280, confidence: 0.4 }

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
