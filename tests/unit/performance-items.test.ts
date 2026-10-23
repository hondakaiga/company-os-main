import { describe, expect, it } from 'vitest'

import { EXTRA_ITEMS, resolveItemSettings } from '@/modules/performance/domain/performance'

describe('resolveItemSettings: 会社ごとの実績項目（030）', () => {
  it('設定が無ければ MNP〜光の 6 つ（追加の枠は隠す）', () => {
    const items = resolveItemSettings({}, EXTRA_ITEMS)
    expect(items.visible).toEqual(['mnp', 'new', 'up', 'card', 'denki', 'hikari'])
    expect(items.labels.mnp).toBe('MNP')
  })

  it('名前を変えられる。空欄は既定の名前', () => {
    const items = resolveItemSettings({ mnp: '乗り換え', new: '  ' }, EXTRA_ITEMS)
    expect(items.labels.mnp).toBe('乗り換え')
    expect(items.labels.new).toBe('新規')
  })

  it('使わない項目は出さず、追加の枠は名前を付けて使える', () => {
    const items = resolveItemSettings({ extra1: '機種変更' }, ['card', 'denki', 'extra2', 'extra3', 'extra4'])
    expect(items.visible).toEqual(['mnp', 'new', 'up', 'hikari', 'extra1'])
    expect(items.labels.extra1).toBe('機種変更')
  })

  it('全部を隠しても 1 つは残す（入力できなくならないように）', () => {
    const items = resolveItemSettings({}, ['mnp', 'new', 'up', 'card', 'denki', 'hikari', ...EXTRA_ITEMS])
    expect(items.visible).toEqual(['mnp'])
  })
})
