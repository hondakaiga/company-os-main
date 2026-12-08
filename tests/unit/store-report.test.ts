import { describe, expect, it } from 'vitest'

import { PERFORMANCE_ITEM_LABELS, ZERO_COUNTS, type CarrierItemUsage } from '@/modules/performance/domain/performance'
import { grandTotal, parseStoreCounts, storeItems, sumByStore } from '@/modules/performance/domain/store-report'

const usage: CarrierItemUsage = {
  mnp: true, new: true, up: false, card: false, denki: false, hikari: false,
  extra1: true, extra2: false, extra3: false, extra4: false,
}

describe('storeItems', () => {
  it('事業で使う項目のうち、キャリアで使うものを事業の順で返す', () => {
    expect(storeItems({ labels: PERFORMANCE_ITEM_LABELS, visible: ['new', 'mnp', 'up'] }, usage)).toEqual(['new', 'mnp'])
  })
})

describe('parseStoreCounts', () => {
  it('空欄は 0、全角数字も読む、入れない項目は 0', () => {
    const result = parseStoreCounts({ mnp: '１２', new: '', up: '5', extra1: ' 3 ' }, ['mnp', 'new', 'extra1'])
    expect(result).toEqual({ ok: true, counts: { ...ZERO_COUNTS, mnp: 12, extra1: 3 }, booth: { mnp: 0, new: 0 } })
  })
  it('整数でない・上限を超える値は弾く', () => {
    expect(parseStoreCounts({ mnp: '1.5' }, ['mnp'])).toMatchObject({ ok: false, item: 'mnp' })
    expect(parseStoreCounts({ new: '-1' }, ['new'])).toMatchObject({ ok: false, item: 'new' })
    expect(parseStoreCounts({ mnp: '100000' }, ['mnp'])).toMatchObject({ ok: false, item: 'mnp' })
    expect(parseStoreCounts({ mnp: '99999' }, ['mnp'])).toMatchObject({ ok: true })
  })
  it('うちブースは全体以下。足し合わせずにそのまま持つ', () => {
    expect(parseStoreCounts({ mnp: '5', mnp_booth: '2', new: '3', new_booth: '３' }, ['mnp', 'new'])).toEqual({
      ok: true,
      counts: { ...ZERO_COUNTS, mnp: 5, new: 3 },
      booth: { mnp: 2, new: 3 },
    })
    expect(parseStoreCounts({ mnp: '1', mnp_booth: '2' }, ['mnp'])).toMatchObject({ ok: false, item: 'mnp_booth' })
    expect(parseStoreCounts({ new: '1', new_booth: 'x' }, ['new'])).toMatchObject({ ok: false, item: 'new_booth' })
    // 店舗で使わない項目のブースは読まない
    expect(parseStoreCounts({ mnp: '1', new_booth: '9' }, ['mnp'])).toMatchObject({ ok: true, booth: { mnp: 0, new: 0 } })
  })
})

describe('sumByStore', () => {
  it('店舗ごとに日数と件数を足す', () => {
    const totals = sumByStore([
      { siteId: 's1', workDate: '2026-12-01', counts: { ...ZERO_COUNTS, mnp: 2, new: 1 }, booth: { mnp: 1, new: 0 } },
      { siteId: 's1', workDate: '2026-12-02', counts: { ...ZERO_COUNTS, mnp: 3 }, booth: { mnp: 2, new: 0 } },
      { siteId: 's2', workDate: '2026-12-01', counts: { ...ZERO_COUNTS, new: 4 }, booth: { mnp: 0, new: 4 } },
    ])
    expect(totals.get('s1')).toEqual({ siteId: 's1', days: 2, counts: { ...ZERO_COUNTS, mnp: 5, new: 1 }, booth: { mnp: 3, new: 0 } })
    expect(totals.get('s2')?.counts.new).toBe(4)
    expect(totals.has('s3')).toBe(false)
    expect(grandTotal(totals.values())).toEqual({
      siteId: '',
      days: 3,
      counts: { ...ZERO_COUNTS, mnp: 5, new: 5 },
      booth: { mnp: 3, new: 4 },
    })
  })
})
