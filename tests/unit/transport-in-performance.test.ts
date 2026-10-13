import { describe, expect, it } from 'vitest'

import {
  describeBulkResult,
  MAX_BULK_APPROVALS,
  pickBulkTransportApprovals,
  summarizeByPayer,
  type BulkCandidate,
} from '@/modules/approvals/domain/bulk'
import {
  performanceTransportField,
  pickCalendarTransport,
} from '@/modules/expenses/domain/transport'

describe('pickCalendarTransport（カレンダーで入れた交通費）', () => {
  const today = '2026-10-12'
  const cell = (
    date: string,
    amount: string,
    initial = '',
    locked = false,
    route = '新宿〜渋谷',
    initialRoute = '新宿〜渋谷',
  ) => ({
    date,
    amount,
    initial,
    route,
    initialRoute,
    locked,
  })

  it('今日までの日で、入れた・変えた日だけを申請する', () => {
    const result = pickCalendarTransport(
      [
        cell('2026-10-11', '640'),
        cell('2026-10-12', '６４０'),
        cell('2026-10-10', '640', '640'),
        cell('2026-10-09', ''),
        cell('2026-10-08', '1,200'),
      ],
      today,
    )
    expect(result.errors).toEqual([])
    expect(result.rows).toEqual([
      { date: '2026-10-11', amount: 640, route: '新宿〜渋谷' },
      { date: '2026-10-12', amount: 640, route: '新宿〜渋谷' },
      { date: '2026-10-08', amount: 1200, route: '新宿〜渋谷' },
    ])
  })

  it('金額が同じでも区間を変えた日は申請し直す', () => {
    const result = pickCalendarTransport(
      [cell('2026-10-11', '640', '640', false, ' 新宿〜渋谷 ', '')],
      today,
    )
    expect(result.rows).toEqual([{ date: '2026-10-11', amount: 640, route: '新宿〜渋谷' }])
  })

  it('区間が空なら誤りにする（金額とセットで必須）', () => {
    const result = pickCalendarTransport([cell('2026-10-11', '640', '', false, ' ')], today)
    expect(result.rows).toEqual([])
    expect(result.errors[0]).toContain('区間')
  })

  it('まだ来ていない日は入れられない', () => {
    const result = pickCalendarTransport([cell('2026-10-13', '640')], today)
    expect(result.rows).toEqual([])
    expect(result.errors[0]).toContain('10月13日')
  })

  it('申請済みの日（locked）は送られてきても触らない', () => {
    expect(pickCalendarTransport([cell('2026-10-11', '999', '640', true)], today).rows).toEqual([])
  })

  it('数字でない・0 円・上限超えは誤りとして返す', () => {
    const result = pickCalendarTransport(
      [cell('2026-10-01', 'abc'), cell('2026-10-02', '0'), cell('2026-10-03', '100001')],
      today,
    )
    expect(result.rows).toEqual([])
    expect(result.errors).toHaveLength(3)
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
    expect(pickBulkTransportApprovals(pending, null, 'me', true).map((e) => e.id)).toEqual([
      't1',
      't2',
    ])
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
    ).toEqual(
      [
        { payerMemberId: 'b', count: 1, amount: 1200 },
        { payerMemberId: 'a', count: 2, amount: 1280 },
      ].sort((x, y) => y.amount - x.amount),
    )
  })
})

describe('describeBulkResult', () => {
  it('件数と合計を伝える', () => {
    expect(describeBulkResult({ approved: 3, approvedAmount: 1920, failed: 0 })).toBe(
      '交通費 3 件（合計 1,920 円）を承認しました。',
    )
  })
  it('一部失敗したら、残りを確認するよう伝える', () => {
    expect(describeBulkResult({ approved: 2, approvedAmount: 1280, failed: 1 })).toContain(
      '1 件は承認できませんでした',
    )
  })
  it('何も承認しなかった', () => {
    expect(describeBulkResult({ approved: 0, approvedAmount: 0, failed: 0 })).toContain(
      'ありませんでした',
    )
  })
})

describe('performanceTransportField（実績の登録画面の交通費の欄）', () => {
  const day = (
    status: 'draft' | 'submitted' | 'approved' | 'returned' | 'rejected',
    amount = 640,
  ) => ({
    amount,
    status,
    route: '新宿〜町田',
    usedOn: '2026-10-12',
  })

  it('何もなければ空欄', () => {
    expect(performanceTransportField(null, null)).toEqual({
      kind: 'editable',
      defaultAmount: '',
      defaultRoute: '',
    })
  })

  it('その日の分が無ければ前回の金額・区間を初期値にする', () => {
    expect(performanceTransportField(null, day('approved', 500))).toEqual({
      kind: 'editable',
      defaultAmount: '500',
      defaultRoute: '新宿〜町田',
    })
  })

  it('申請済み以降のその日の分は書き換えさせない（区間も見せる）', () => {
    expect(performanceTransportField(day('submitted'), null)).toEqual({
      kind: 'locked',
      amount: 640,
      route: '新宿〜町田',
      status: 'submitted',
    })
  })

  it('差戻しのその日の分は直せる（その日の金額を初期値にする）', () => {
    expect(performanceTransportField(day('returned', 700), day('approved', 500))).toEqual({
      kind: 'editable',
      defaultAmount: '700',
      defaultRoute: '新宿〜町田',
    })
  })
})
