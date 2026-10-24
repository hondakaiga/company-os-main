/**
 * 実績の「事業」（純粋関数）。032・ADR 0019。
 *
 * 1 つの会社で複数の事業の実績を管理する。事業ごとに次を持つ。
 *   - 階層の呼び名（1 段目・2 段目・3 段目。2 段目は使わなくてよい）
 *     例: 携帯販売 = キャリア → 会社名 → 現場 ／ 保険 = 保険会社 → 商品
 *   - 項目（10 枠）の名前と使う項目
 *   - 生産性の分子に入れる項目、「〇〇のみ」で見る項目、案件数に入れる項目
 *
 * 件数の列は 10 枠のまま。枠の名前を事業ごとに付け替えて使う。
 */

import {
  CASE_COUNT_ITEMS,
  MNP_PRODUCTIVITY_ITEMS,
  PERFORMANCE_ITEMS,
  PERFORMANCE_ITEM_LABELS,
  PRODUCTIVITY_ITEMS,
  isPerformanceItem,
  type ItemSettings,
  type PerformanceItem,
} from './performance'

/** 新しい事業の項目の既定の名前（携帯販売の名前は既存の事業だけに使う） */
export const GENERIC_ITEM_LABELS: Record<PerformanceItem, string> = {
  mnp: '項目1',
  new: '項目2',
  up: '項目3',
  card: '項目4',
  denki: '項目5',
  hikari: '項目6',
  extra1: '項目7',
  extra2: '項目8',
  extra3: '項目9',
  extra4: '項目10',
}

export interface BusinessLevels {
  level1: string
  /** null なら 2 段目は使わない */
  level2: string | null
  level3: string
}

/** 生産性と案件数の数え方 */
export interface CountingRule {
  /** 生産性（All）の分子 */
  productivityItems: readonly PerformanceItem[]
  /** 「〇〇のみ」で見る項目。null なら切り替えを出さない */
  focusItem: PerformanceItem | null
  /** 案件数 */
  caseItems: readonly PerformanceItem[]
}

/** 事業を指定しないとき（事業の導入前と同じ数え方） */
export const DEFAULT_COUNTING_RULE: CountingRule = {
  productivityItems: PRODUCTIVITY_ITEMS,
  focusItem: MNP_PRODUCTIVITY_ITEMS[0] ?? null,
  caseItems: CASE_COUNT_ITEMS,
}

export interface PerformanceBusiness {
  id: string
  name: string
  levels: BusinessLevels
  itemSet: ItemSettings
  rule: CountingRule
  sortOrder: number
}

/** DB の行の形（repository が渡す） */
export interface BusinessRowInput {
  id: string
  name: string
  level1_label: string
  level2_label: string | null
  level3_label: string
  item_labels: unknown
  items_visible: readonly string[]
  productivity_items: readonly string[]
  focus_item: string | null
  case_items: readonly string[]
  sort_order: number
}

function onlyItems(values: readonly string[]): PerformanceItem[] {
  return PERFORMANCE_ITEMS.filter((item) => values.includes(item))
}

/** 使う項目は画面の並び順（保存した順）を保つ */
function orderedItems(values: readonly string[]): PerformanceItem[] {
  const seen = new Set<string>()
  return values.filter((value): value is PerformanceItem => {
    if (!isPerformanceItem(value) || seen.has(value)) return false
    seen.add(value)
    return true
  })
}

export function toBusiness(row: BusinessRowInput): PerformanceBusiness {
  const overrides =
    row.item_labels !== null && typeof row.item_labels === 'object' && !Array.isArray(row.item_labels)
      ? (row.item_labels as Record<string, unknown>)
      : {}
  const labels = { ...PERFORMANCE_ITEM_LABELS }
  for (const item of PERFORMANCE_ITEMS) {
    const name = overrides[item]
    if (typeof name === 'string' && name.trim() !== '') labels[item] = name.trim()
  }
  const visible = orderedItems(row.items_visible)
  const focus = row.focus_item !== null && isPerformanceItem(row.focus_item) ? row.focus_item : null

  return {
    id: row.id,
    name: row.name,
    levels: {
      level1: row.level1_label,
      level2: row.level2_label !== null && row.level2_label.trim() !== '' ? row.level2_label : null,
      level3: row.level3_label,
    },
    itemSet: { labels, visible: visible.length > 0 ? visible : ['mnp'] },
    rule: {
      productivityItems: onlyItems(row.productivity_items),
      focusItem: focus,
      caseItems: onlyItems(row.case_items),
    },
    sortOrder: row.sort_order,
  }
}

/**
 * URL の ?b= から事業を選ぶ。無い・知らない値なら最初の事業。事業が 1 つも無ければ null。
 */
export function pickBusiness(
  businesses: readonly PerformanceBusiness[],
  requested: string | null | undefined,
): PerformanceBusiness | null {
  return businesses.find((business) => business.id === requested) ?? businesses[0] ?? null
}

/** 1 段目＋2 段目の行の表示名（2 段目を使わない事業は 1 段目だけ） */
export function rowLabel(code: string, name: string, levels: BusinessLevels): string {
  if (levels.level2 === null || name === '' || name === code) return code
  return `${code}（${name}）`
}

/** 「〇〇別」の見出し */
export function breakdownTitle(levels: BusinessLevels): string {
  return `${levels.level1}別`
}
