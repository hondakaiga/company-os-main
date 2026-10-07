/**
 * 交通費の検証の検査。
 *
 * 1 日ぶんの金額が 20 行並ぶ画面なので、打ち間違いが混ざりやすい。
 * 「金額が無い日」と「入れ忘れた日」を取り違えると、
 * 黙って登録されない日ができたり、根拠の無い行が通ったりする。
 */

import { describe, expect, it } from 'vitest'

import {
  MAX_TRANSPORT_AMOUNT,
  RECEIPT_REQUIRED_OVER,
  checkTransportRows,
  describeTransport,
  transportTotal,
  type TransportRow,
} from '@/modules/expenses/domain/transport'

function row(overrides: Partial<TransportRow> = {}): TransportRow {
  return {
    usedOn: '2026-10-01',
    amount: 840,
    siteId: null,
    destination: '町田店',
    route: null,
    roundTrip: true,
    ...overrides,
  }
}

describe('交通費の検証', () => {
  it('ふつうの行はそのまま通る', () => {
    const checked = checkTransportRows([row()])
    expect(checked.rows).toHaveLength(1)
    expect(checked.issues).toHaveLength(0)
    expect(checked.clearing).toHaveLength(0)
  })

  it('金額も行き先も無い日は「入れない日」として扱う（誤りではない）', () => {
    const checked = checkTransportRows([
      row({ amount: 0, destination: null, route: null, siteId: null }),
    ])
    expect(checked.issues).toHaveLength(0)
    expect(checked.rows).toHaveLength(0)
    expect(checked.clearing).toHaveLength(1)
  })

  it('行き先だけ入れて金額を忘れた日は誤りにする', () => {
    const checked = checkTransportRows([row({ amount: 0 })])
    expect(checked.issues).toHaveLength(1)
    expect(checked.issues[0]?.field).toBe('amount')
    expect(checked.rows).toHaveLength(0)
    expect(checked.clearing).toHaveLength(0)
  })

  it('金額だけ入れて行き先も区間も無い日は誤りにする（根拠が残らない）', () => {
    const checked = checkTransportRows([row({ destination: null, route: null, siteId: null })])
    expect(checked.issues).toHaveLength(1)
    expect(checked.issues[0]?.field).toBe('destination')
  })

  it('現場を選んでいれば、行き先も区間も空でよい', () => {
    const checked = checkTransportRows([
      row({ destination: null, route: null, siteId: 'site-1' }),
    ])
    expect(checked.issues).toHaveLength(0)
    expect(checked.rows).toHaveLength(1)
  })

  it('区間だけでもよい', () => {
    const checked = checkTransportRows([row({ destination: null, route: '新宿〜町田' })])
    expect(checked.issues).toHaveLength(0)
    expect(checked.rows).toHaveLength(1)
  })

  it('同じ日が 2 行あると誤りにする（どちらが正しいか決められない）', () => {
    const checked = checkTransportRows([row(), row({ amount: 1200 })])
    expect(checked.rows).toHaveLength(1)
    expect(checked.issues).toHaveLength(1)
    expect(checked.issues[0]?.message).toContain('1 日 1 行')
  })

  it('日付の形が違う行は誤りにする', () => {
    const checked = checkTransportRows([row({ usedOn: '2026/10/01' })])
    expect(checked.issues).toHaveLength(1)
    expect(checked.rows).toHaveLength(0)
  })

  it('1 日の上限を超えたら止める（桁の打ち間違い）', () => {
    const checked = checkTransportRows([row({ amount: MAX_TRANSPORT_AMOUNT + 1 })])
    expect(checked.issues).toHaveLength(1)
    expect(checked.issues[0]?.message).toContain('桁')
  })

  it('上限ちょうどは通る', () => {
    const checked = checkTransportRows([row({ amount: MAX_TRANSPORT_AMOUNT })])
    expect(checked.issues).toHaveLength(0)
  })

  it('領収書が要る金額は、止めずに注意だけ出す', () => {
    const checked = checkTransportRows([row({ amount: RECEIPT_REQUIRED_OVER + 1 })])
    expect(checked.issues).toHaveLength(0)
    expect(checked.rows).toHaveLength(1)
    expect(checked.warnings).toHaveLength(1)
    expect(checked.warnings[0]?.message).toContain('領収書')
  })

  it('ちょうど 30,000 円では注意を出さない', () => {
    const checked = checkTransportRows([row({ amount: RECEIPT_REQUIRED_OVER })])
    expect(checked.warnings).toHaveLength(0)
  })

  it('小数は受け付けない', () => {
    const checked = checkTransportRows([row({ amount: 840.5 })])
    expect(checked.issues).toHaveLength(1)
  })

  it('誤りのある行があっても、正しい行は保存の対象に残る', () => {
    const checked = checkTransportRows([
      row({ usedOn: '2026-10-01' }),
      row({ usedOn: '2026-10-02', destination: null, route: null }),
      row({ usedOn: '2026-10-03', amount: 1200 }),
    ])
    expect(checked.rows.map((item) => item.usedOn)).toEqual(['2026-10-01', '2026-10-03'])
    expect(checked.issues).toHaveLength(1)
  })
})

describe('合計と表示', () => {
  it('保存する行だけを足す', () => {
    expect(
      transportTotal([
        row({ usedOn: '2026-10-01', amount: 840 }),
        row({ usedOn: '2026-10-02', amount: 1200 }),
        row({ usedOn: '2026-10-03', amount: 0 }),
      ]),
    ).toBe(2040)
  })

  it('1 行も無ければ 0', () => {
    expect(transportTotal([])).toBe(0)
  })

  it('行き先があればそれを出し、無ければ区間を出す', () => {
    expect(describeTransport({ destination: '町田店', route: '新宿〜町田' })).toBe('町田店')
    expect(describeTransport({ destination: null, route: '新宿〜町田' })).toBe('新宿〜町田')
    expect(describeTransport({ destination: '', route: '新宿〜町田' })).toBe('新宿〜町田')
    expect(describeTransport({ destination: null, route: null })).toBe('—')
  })
})
