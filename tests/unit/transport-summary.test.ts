import { describe, expect, it } from 'vitest'

import { summarizeTransportByMember, transportPerWorkedDay } from '@/modules/expenses/domain/transport'

describe('summarizeTransportByMember（実績の画面に出す交通費の月間集計）', () => {
  it('人ごとに合計と日数を出す', () => {
    const result = summarizeTransportByMember([
      { payerMemberId: 'a', amount: 640, status: 'submitted' },
      { payerMemberId: 'a', amount: 640, status: 'approved' },
      { payerMemberId: 'b', amount: 1200, status: 'settled' },
    ])
    expect(result.get('a')).toEqual({ total: 1280, days: 2 })
    expect(result.get('b')).toEqual({ total: 1200, days: 1 })
  })

  it('下書き・差戻し・却下は数えない（まだ確定していない金額を混ぜない）', () => {
    const result = summarizeTransportByMember([
      { payerMemberId: 'a', amount: 640, status: 'draft' },
      { payerMemberId: 'a', amount: 640, status: 'returned' },
      { payerMemberId: 'a', amount: 640, status: 'rejected' },
      { payerMemberId: 'a', amount: 500, status: 'awaiting_settlement' },
    ])
    expect(result.get('a')).toEqual({ total: 500, days: 1 })
  })

  it('立替者がメンバーでない行と、金額 0 の行は数えない', () => {
    const result = summarizeTransportByMember([
      { payerMemberId: null, amount: 640, status: 'approved' },
      { payerMemberId: 'a', amount: 0, status: 'approved' },
    ])
    expect(result.size).toBe(0)
  })
})

describe('transportPerWorkedDay（稼働 1 日あたりの交通費）', () => {
  it('合計 ÷ 稼働日数を四捨五入する', () => {
    expect(transportPerWorkedDay(1000, 3)).toBe(333)
    expect(transportPerWorkedDay(1001, 2)).toBe(501)
  })

  it('稼働日数が 0 なら出せない', () => {
    expect(transportPerWorkedDay(640, 0)).toBeNull()
  })
})
