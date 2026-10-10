import { describe, expect, it } from 'vitest'

import {
  describeBulkResult,
  MAX_BULK_APPROVALS,
  pickBulkTransportApprovals,
  summarizeByPayer,
  type BulkCandidate,
} from '@/modules/approvals/domain/bulk'
import { performanceTransportField } from '@/modules/expenses/domain/transport'

describe('performanceTransportField（実績の登録画面の交通費の欄）', () => {
  it('その日も前の日も無ければ、空欄で入力できる', () => {
    expect(performanceTransportField(null, null)).toEqual({
      kind: 'editable',
      defaultAmount: '',
      defaultRoute: '',
    })
  })

  it('その日が無ければ、直近の日の金額と区間を初期値にする', () => {
    expect(
      performanceTransportField(null, { amount: 640, status: 'approved', route: '新宿〜渋谷' }),
    ).toEqual({ kind: 'editable', defaultAmount: '640', defaultRoute: '新宿〜渋谷' })
  })

  it('その日が下書き・差戻しなら、その日の値で入力できる', () => {
    for (const status of ['draft', 'returned'] as const) {
      expect(
        performanceTransportField(
          { amount: 800, status, route: null },
          { amount: 640, status: 'approved', route: 'x' },
        ),
      ).toEqual({ kind: 'editable', defaultAmount: '800', defaultRoute: '' })
    }
  })

  it('その日が申請済み以降なら、見せるだけにする（ここから書き換えさせない）', () => {
    for (const status of ['submitted', 'approved', 'awaiting_settlement', 'settled', 'rejected'] as const) {
      expect(performanceTransportField({ amount: 800, status, route: null }, null)).toEqual({
        kind: 'locked',
        amount: 800,
        status,
      })
    }
  })
})

const row = (overrides: Partial<BulkCandidate>): BulkCandidate => ({
  id: 'e1',
  amount: 640,
  payerMemberId: 'a',
  isTransport: true,
  status: 'submitted',
  ...overrides,
})

describe('pickBulkTransportApprovals（まとめて承認の対象）', () => {
  const pending = [
    row({ id: 't1', payerMemberId: 'a' }),
    row({ id: 't2', payerMemberId: 'me' }),
    row({ id: 'x1', isTransport: false }),
    row({ id: 't3', status: 'approved' }),
  ]

  it('交通費・承認待ち・自分以外だけを選ぶ', () => {
    expect(pickBulkTransportApprovals(pending, null, 'me', false).map((e) => e.id)).toEqual(['t1'])
  })

  it('自己承認が許されていれば自分の分も含める', () => {
    expect(pickBulkTransportApprovals(pending, null, 'me', true).map((e) => e.id)).toEqual(['t1', 't2'])
  })

  it('画面に出ていなかった ID は承認しない。交通費以外の ID を混ぜられても選ばない', () => {
    expect(pickBulkTransportApprovals(pending, ['x1', 't3'], 'me', true)).toEqual([])
    expect(pickBulkTransportApprovals(pending, ['t2'], 'me', true).map((e) => e.id)).toEqual(['t2'])
  })

  it('上限を超えた分は選ばない', () => {
    const many = Array.from({ length: MAX_BULK_APPROVALS + 5 }, (_, i) => row({ id: `t${i}` }))
    expect(pickBulkTransportApprovals(many, null, 'me', false)).toHaveLength(MAX_BULK_APPROVALS)
  })
})

describe('summarizeByPayer', () => {
  it('立替者ごとに件数と合計を出し、合計の多い順に並べる', () => {
    expect(
      summarizeByPayer([
        row({ payerMemberId: 'a', amount: 640 }),
        row({ payerMemberId: 'b', amount: 1200 }),
        row({ payerMemberId: 'a', amount: 640 }),
      ]),
    ).toEqual([
      { payerMemberId: 'b', count: 1, amount: 1200 },
      { payerMemberId: 'a', count: 2, amount: 1280 },
    ].sort((x, y) => y.amount - x.amount))
  })
})

describe('describeBulkResult', () => {
  it('件数と合計を伝える', () => {
    expect(describeBulkResult({ approved: 3, approvedAmount: 1920, failed: 0 })).toBe(
      '交通費 3 件（合計 1,920 円）を承認しました。',
    )
  })
  it('一部失敗したら、残りを確認するよう伝える', () => {
    expect(describeBulkResult({ approved: 2, approvedAmount: 1280, failed: 1 })).toContain('1 件は承認できませんでした')
  })
  it('何も承認しなかった', () => {
    expect(describeBulkResult({ approved: 0, approvedAmount: 0, failed: 0 })).toContain('ありませんでした')
  })
})
