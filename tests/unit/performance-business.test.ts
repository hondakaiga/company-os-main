import { describe, expect, it } from 'vitest'

import {
  DEFAULT_COUNTING_RULE,
  breakdownTitle,
  pickBusiness,
  rowLabel,
  toBusiness,
} from '@/modules/performance/domain/business'
import { ZERO_COUNTS } from '@/modules/performance/domain/performance'
import {
  availableModes,
  caseCount,
  caseFormula,
  modeFor,
  productivity,
  productivityFormula,
  productivityModeLabel,
} from '@/modules/performance/domain/productivity'

const insurance = toBusiness({
  id: 'b2',
  name: '保険',
  level1_label: '保険会社',
  level2_label: null,
  level3_label: '商品',
  item_labels: { mnp: '契約件数', new: '見込み', up: '紹介' },
  items_visible: ['new', 'mnp', 'up', 'zzz'],
  productivity_items: ['mnp'],
  focus_item: null,
  case_items: ['mnp', 'up'],
  sort_order: 20,
})

const mobile = toBusiness({
  id: 'b1',
  name: '携帯販売',
  level1_label: 'キャリア',
  level2_label: '会社名',
  level3_label: '現場',
  item_labels: {},
  items_visible: ['mnp', 'new', 'up', 'card', 'denki', 'hikari'],
  productivity_items: ['mnp', 'new'],
  focus_item: 'mnp',
  case_items: ['mnp', 'new', 'up'],
  sort_order: 10,
})

describe('事業（032）', () => {
  it('項目の名前・並び・段の呼び名を事業ごとに持つ（知らない枠は捨てる）', () => {
    expect(insurance.itemSet.visible).toEqual(['new', 'mnp', 'up'])
    expect(insurance.itemSet.labels.mnp).toBe('契約件数')
    expect(insurance.levels).toEqual({ level1: '保険会社', level2: null, level3: '商品' })
    expect(breakdownTitle(insurance.levels)).toBe('保険会社別')
  })

  it('2 段目を使わない事業は 1 段目の名前だけを出す', () => {
    expect(rowLabel('A生命', 'A生命', insurance.levels)).toBe('A生命')
    expect(rowLabel('docomo', '株式会社X', mobile.levels)).toBe('docomo（株式会社X）')
  })

  it('?b= で事業を選ぶ。無い・知らない値は最初の事業', () => {
    expect(pickBusiness([mobile, insurance], 'b2')?.name).toBe('保険')
    expect(pickBusiness([mobile, insurance], 'nope')?.name).toBe('携帯販売')
    expect(pickBusiness([], 'b2')).toBeNull()
  })
})

describe('事業ごとの生産性と案件数', () => {
  const counts = { ...ZERO_COUNTS, mnp: 6, new: 2, up: 3 }

  it('既定（携帯販売）は MNP + 新規、案件数は MNP + 新規 + UP', () => {
    expect(productivity(counts, 4, 'all')).toBe(2)
    expect(productivity(counts, 4, 'mnp')).toBe(1.5)
    expect(caseCount(counts)).toBe(11)
    expect(caseCount(counts, DEFAULT_COUNTING_RULE)).toBe(11)
  })

  it('事業で決めた項目で数える', () => {
    expect(productivity(counts, 3, 'all', insurance.rule)).toBe(2)
    expect(caseCount(counts, insurance.rule)).toBe(9)
    expect(productivityFormula(insurance.rule, insurance.itemSet, 'all')).toBe('契約件数 ÷ 稼働人日')
    expect(caseFormula(insurance.rule, insurance.itemSet)).toBe('契約件数 + 紹介')
  })

  it('「〇〇のみ」が無い事業では All だけ（mnp を指定されても All）', () => {
    expect(availableModes(insurance.rule)).toEqual(['all'])
    expect(modeFor('mnp', insurance.rule)).toBe('all')
    expect(availableModes(mobile.rule)).toEqual(['all', 'mnp'])
    expect(productivityModeLabel('mnp', mobile.rule, mobile.itemSet)).toBe('MNPのみ')
    expect(productivityFormula(mobile.rule, mobile.itemSet, 'all')).toBe('(MNP + 新規) ÷ 稼働人日')
  })
})
