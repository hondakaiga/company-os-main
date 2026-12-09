/**
 * 追加の法定控除の計算（純粋関数。ADR 0043）。
 *
 * 制度として新しい種類の控除が始まったとき、コードを変えずに足せるようにするための計算。
 * 表（EXTRA_DEDUCTION_RULES）は rates.ts にあり、公開された法令値ファイルで届く。表が空なら、何もしない。
 *
 * 【同じ識別子の行が重なったとき】
 *   二重に引かないよう、識別子ごとに「その月に当てはまる行のうち、from が一番新しい 1 行」だけを使う。
 */

import type { DeductionCategory } from '@/modules/payslips/domain/item-category'

import { monthIndex, type ExtraDeductionRule } from './rates'

const RATE_UNIT = 100000

export interface ExtraDeductionInsured {
  health: boolean
  pension: boolean
  employment: boolean
}

export interface ExtraDeductionResult {
  lines: Array<{ name: string; amount: number; category: DeductionCategory }>
  /** 所得税の計算で社会保険料として差し引く額 */
  socialAmount: number
  basis: string[]
}

function roundOf(rounding: ExtraDeductionRule['rounding'], numerator: number): number {
  const quotient = Math.floor(numerator / RATE_UNIT)
  const remainder = numerator - quotient * RATE_UNIT
  if (rounding === 'floor') return quotient
  if (rounding === 'round') return remainder * 2 >= RATE_UNIT ? quotient + 1 : quotient
  return remainder * 2 <= RATE_UNIT ? quotient : quotient + 1
}

/** その月に当てはまる行（識別子ごとに from が一番新しい 1 行） */
export function activeExtraRules(
  rules: readonly ExtraDeductionRule[],
  month: { year: number; month: number },
): ExtraDeductionRule[] {
  const index = monthIndex(month.year, month.month)
  const byCode = new Map<string, ExtraDeductionRule>()
  for (const rule of rules) {
    if (index < monthIndex(rule.from.year, rule.from.month) || index > monthIndex(rule.to.year, rule.to.month)) continue
    const current = byCode.get(rule.code)
    if (current === undefined || monthIndex(rule.from.year, rule.from.month) > monthIndex(current.from.year, current.from.month)) {
      byCode.set(rule.code, rule)
    }
  }
  return [...byCode.values()]
}

export function extraDeductionsFor(input: {
  rules: readonly ExtraDeductionRule[]
  /** 保険料の対象月（給与）・支払った月（賞与） */
  month: { year: number; month: number }
  insured: ExtraDeductionInsured
  /** 標準報酬月額（賞与は標準賞与額）。決められないときは null */
  standard: number | null
  gross: number
}): ExtraDeductionResult {
  const result: ExtraDeductionResult = { lines: [], socialAmount: 0, basis: [] }
  for (const rule of activeExtraRules(input.rules, input.month)) {
    const applies =
      rule.appliesTo === 'health_insured'
        ? input.insured.health
        : rule.appliesTo === 'pension_insured'
          ? input.insured.pension
          : input.insured.employment
    if (!applies) continue
    const base = rule.base === 'standard' ? input.standard : input.gross
    if (base === null || base <= 0) continue
    const amount = roundOf(rule.rounding, base * rule.employeeRate)
    if (amount <= 0) continue
    const category: DeductionCategory = rule.deductibleFromTax ? 'social' : 'other'
    result.lines.push({ name: rule.name, amount, category })
    if (rule.deductibleFromTax) result.socialAmount += amount
    result.basis.push(
      `${rule.name} ${rule.employeeRate / 1000}%（${rule.base === 'standard' ? '標準の額' : '総額'} ${base.toLocaleString('ja-JP')} 円に対して）`,
    )
  }
  return result
}
