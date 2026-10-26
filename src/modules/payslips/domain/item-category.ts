/**
 * 明細の行の種類（純粋関数。041・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】改善の提案「保険料や税を行の名前で数えている。名前を少し変えると数えられない」→「実装して」
 *
 * 帳簿・年末調整・給与仕訳・納付・PDF の並びは、行の名前ではなく、この種類で数える。
 * 041 より前の行（種類が無い）と、種類を選ばずに足した行は、名前から推し量る（inferCategory）。
 */

import type { PayslipKind } from './payslip'

export const EARNING_CATEGORIES = ['pay', 'commute', 'reimburse', 'year_end'] as const
export const DEDUCTION_CATEGORIES = ['social', 'income_tax', 'resident_tax', 'year_end', 'other'] as const
export type EarningCategory = (typeof EARNING_CATEGORIES)[number]
export type DeductionCategory = (typeof DEDUCTION_CATEGORIES)[number]
export type ItemCategory = EarningCategory | DeductionCategory

export type ItemSection = 'earning' | 'deduction'

/** 種類の呼び方（明細の種類で言い方を変える） */
export function categoryLabel(kind: PayslipKind, section: ItemSection, category: ItemCategory): string {
  if (section === 'earning') {
    switch (category) {
      case 'pay':
        return kind === 'contract' ? '報酬' : kind === 'bonus' ? '賞与' : '給与・手当'
      case 'commute':
        return '通勤手当'
      case 'reimburse':
        return '立替経費'
      case 'year_end':
        return '年末調整の還付'
      default:
        return 'そのほか'
    }
  }
  switch (category) {
    case 'social':
      return '社会保険料'
    case 'income_tax':
      return kind === 'contract' ? '源泉徴収税' : '所得税'
    case 'resident_tax':
      return '住民税'
    case 'year_end':
      return '年末調整の徴収'
    default:
      return 'そのほか'
  }
}

/** 明細の種類ごとに選べる種類 */
export function categoriesFor(kind: PayslipKind, section: ItemSection): readonly ItemCategory[] {
  if (section === 'earning') {
    if (kind === 'contract') return ['pay', 'reimburse']
    if (kind === 'bonus') return ['pay']
    return EARNING_CATEGORIES
  }
  if (kind === 'contract') return ['income_tax', 'other']
  if (kind === 'bonus') return ['social', 'income_tax', 'other']
  return DEDUCTION_CATEGORIES
}

export function isItemCategory(section: ItemSection, value: unknown): value is ItemCategory {
  return section === 'earning'
    ? (EARNING_CATEGORIES as readonly unknown[]).includes(value)
    : (DEDUCTION_CATEGORIES as readonly unknown[]).includes(value)
}

const SOCIAL = /健康保険|介護保険|厚生年金|雇用保険|子ども・子育て|子ども子育て|社会保険/

/** 名前から種類を推し量る（種類の無い古い行と、名前を入れたときの初めの選択に使う） */
export function inferCategory(kind: PayslipKind, section: ItemSection, name: string, taxable = true): ItemCategory {
  const n = name.trim()
  if (section === 'earning') {
    if (/年末調整/.test(n)) return 'year_end'
    if (/立替|精算/.test(n)) return 'reimburse'
    if (kind === 'contract') return taxable ? 'pay' : 'reimburse'
    if (/通勤/.test(n)) return 'commute'
    return 'pay'
  }
  return inferDeductionCategory(n)
}

/** 控除の行の名前から種類を推し量る */
export function inferDeductionCategory(name: string): DeductionCategory {
  const n = name.trim()
  if (/年末調整/.test(n)) return 'year_end'
  if (SOCIAL.test(n)) return 'social'
  if (/所得税|源泉徴収|源泉税/.test(n)) return 'income_tax'
  if (/住民税|市民税|県民税|都民税/.test(n)) return 'resident_tax'
  return 'other'
}

/** 行の種類（入っていればそれ、無ければ名前から） */
export function categoryOf(
  kind: PayslipKind,
  item: { section: ItemSection; name: string; taxable?: boolean; category?: ItemCategory | null },
): ItemCategory {
  if (item.category !== undefined && item.category !== null && isItemCategory(item.section, item.category)) {
    return item.category
  }
  return inferCategory(kind, item.section, item.name, item.taxable !== false)
}

/** 種類を選んだときの「税の対象か」の初めの値（支給だけ） */
export function defaultTaxableFor(category: ItemCategory): boolean {
  return !(category === 'commute' || category === 'reimburse' || category === 'year_end')
}
