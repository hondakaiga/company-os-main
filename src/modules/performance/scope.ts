import 'server-only'

/**
 * 実績の画面で「どの事業を見ているか」を決める（032）。
 *
 * どの画面も URL の ?b=<事業> で事業を選ぶ。指定が無ければ最初の事業。
 * 事業がまだ 1 つも無い会社（実績を使い始めたばかり）では、会社設定の項目で仮の事業を作って返す
 * （キャリアを最初に足したときに DB が「携帯販売」を作る）。
 */

import type { OrganizationSettings } from '@/modules/organizations/settings'

import {
  DEFAULT_COUNTING_RULE,
  pickBusiness,
  type PerformanceBusiness,
} from './domain/business'
import { resolveItemSettings } from './domain/performance'
import { listBusinesses } from './repository'

export interface PerformanceScope {
  businesses: PerformanceBusiness[]
  business: PerformanceBusiness
  /** 事業が 2 つ以上あるか（あるときだけ切り替えを出し、事業で絞って数える） */
  multiple: boolean
  /** 集計の問い合わせに渡す事業（1 つだけのときは渡さない＝会社全体の数え方のまま） */
  filterBusinessId: string | undefined
}

export async function loadPerformanceScope(
  organizationId: string,
  settings: OrganizationSettings,
  requested: string | null | undefined,
): Promise<PerformanceScope> {
  const businesses = await listBusinesses(organizationId)
  const picked = pickBusiness(businesses, requested)
  const business: PerformanceBusiness = picked ?? {
    id: '',
    name: '実績',
    levels: { level1: 'キャリア', level2: '会社名', level3: '現場' },
    itemSet: resolveItemSettings(settings.performance_item_labels, settings.performance_items_hidden),
    rule: DEFAULT_COUNTING_RULE,
    sortOrder: 0,
  }
  const multiple = businesses.length > 1
  return {
    businesses,
    business,
    multiple,
    filterBusinessId: multiple && business.id !== '' ? business.id : undefined,
  }
}

/** 今の URL の問い合わせに ?b= を差し替えた URL */
export function withBusiness(path: string, params: Record<string, string | undefined>, businessId: string): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && key !== 'b') query.set(key, value)
  }
  query.set('b', businessId)
  return `${path}?${query.toString()}`
}

/** 入力画面に渡す事業の一覧（事業がまだ無い会社は仮の事業 1 つ） */
export function businessChoices(scope: PerformanceScope): PerformanceBusiness[] {
  return scope.businesses.length > 0 ? scope.businesses : [scope.business]
}
