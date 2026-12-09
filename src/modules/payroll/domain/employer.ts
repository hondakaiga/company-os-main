/**
 * 会社が負担する社会保険料・労働保険料（法定福利費）の見込み（純粋関数。2026-10-27・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】改善の提案「会社負担の社会保険料（法定福利費）・納付額・仕訳が無い」→「追加してください」
 *
 * 【明細から出す】
 *   送った明細の控除の行（本人負担）から、会社負担を見積もる。
 *     健康保険・介護保険・子ども・子育て支援金・厚生年金 … 本人と会社で折半なので、本人負担と同じ額
 *       （健康保険組合で会社の負担が多いときは、会社設定の「会社負担の率」で本人負担から割り戻す）
 *     子ども・子育て拠出金（会社だけが負担） … 厚生年金の標準報酬 × 0.36%（厚生年金保険料の総額から割り戻す）
 *     雇用保険（会社負担） … 賃金 × 事業主負担率（雇用保険料を引いている人だけ）
 *     労災保険・一般拠出金（会社だけが負担） … 賃金 × 労災保険率（会社設定。役員は除く）・0.02/1000
 *   実際に納める額は、日本年金機構の納入告知書・労働保険の年度更新で決まる。ここは資金繰りと仕訳のための見込み
 *   （1 人あたり 1 円程度の端数の差が出ることがある）。
 *
 * 【率】法令の値は rates.ts（雇用保険の事業主負担率・子ども・子育て拠出金率・一般拠出金率）。10 万分率（18,300 = 18.3%）
 */

import { divideAndRound } from '@/modules/shared/domain/integer-math'

import type { PaidSlip } from './ledger'
import {
  CHILD_CONTRIBUTION_RATE,
  EMPLOYMENT_EMPLOYER_RATES,
  EXTRA_DEDUCTION_RULES,
  GENERAL_CONTRIBUTION_RATE,
  PENSION_RATE,
  monthIndex,
  type EmploymentBusiness,
} from './rates'

// ---------------------------------------------------------------------------
// 控除の行の見分け（社会保険料の行の中の内訳）
// ---------------------------------------------------------------------------

export type SocialPart = 'health' | 'care' | 'child_support' | 'pension' | 'employment' | 'other'

/** 社会保険料の行の名前から、どの保険かを見分ける（明細の自動の行の名前、よくある言い換え） */
export function socialPartOf(name: string): SocialPart {
  const n = name.trim()
  if (/雇用保険/.test(n)) return 'employment'
  if (/厚生年金/.test(n)) return 'pension'
  if (/介護/.test(n)) return 'care'
  if (/子ども|子育て/.test(n)) return 'child_support'
  if (/健康保険|健保|けんぽ/.test(n)) return 'health'
  return 'other'
}

/**
 * 控除の行の名前が、追加の法定控除（ADR 0043）のどれか。明細の月（締めの月）以前に始まる行のうち、from が一番新しい 1 行。
 * 名前が同じ行が無ければ null。
 */
function extraRuleFor(name: string, year: number, month: number): (typeof EXTRA_DEDUCTION_RULES)[number] | null {
  const index = monthIndex(year, month)
  let found: (typeof EXTRA_DEDUCTION_RULES)[number] | null = null
  for (const rule of EXTRA_DEDUCTION_RULES) {
    if (rule.name !== name.trim()) continue
    if (monthIndex(rule.from.year, rule.from.month) > index) continue
    if (found === null || monthIndex(rule.from.year, rule.from.month) > monthIndex(found.from.year, found.from.month)) found = rule
  }
  return found
}

/** 年度（4 月始まり） */
export function fiscalYearOf(year: number, month: number): number {
  return month >= 4 ? year : year - 1
}

export interface EmployerContext {
  /** 役員か（労災保険の対象外） */
  officer: boolean
  business: EmploymentBusiness
  /** 労災保険率（10 万分率。1000 分の 3 なら 300）。未設定は null（労災保険は出さない） */
  workersCompRate: number | null
  /** 健康保険組合で、会社負担の率（%）が本人と違うとき: { total, employer }。協会けんぽ・折半なら null */
  healthSplit: { totalPercent: number; employerPercent: number } | null
}

export interface EmployerShare {
  slipId: string
  memberId: string
  kind: PaidSlip['kind']
  /** 社会保険（日本年金機構へ納める分）の会社負担 */
  health: number
  care: number
  childSupport: number
  pension: number
  childContribution: number
  /** 追加の法定控除（ADR 0043）の会社負担。表が空なら 0 */
  extra: number
  /** 労働保険（年度更新で納める分）の会社負担 */
  employment: number
  workersComp: number
  generalContribution: number
  /** 本人負担（明細から引いた額） */
  employeeSocial: number
  employeeEmployment: number
  /** 労働保険の対象の賃金（通勤手当を含み、立替経費・年末調整を除く） */
  laborWage: number
  /** 社会保険の会社負担の合計（健康・介護・支援金・厚生年金・拠出金） */
  socialTotal: number
  /** 労働保険の会社負担の合計（雇用・労災・一般拠出金） */
  laborTotal: number
  notes: string[]
}

/** 1 枚の明細の会社負担の見込み。業務委託の支払明細書は対象外（0 を返す） */
export function employerShareOf(slip: PaidSlip, context: EmployerContext): EmployerShare {
  const share: EmployerShare = {
    slipId: slip.id,
    memberId: slip.memberId,
    kind: slip.kind,
    health: 0,
    care: 0,
    childSupport: 0,
    pension: 0,
    childContribution: 0,
    extra: 0,
    employment: 0,
    workersComp: 0,
    generalContribution: 0,
    employeeSocial: 0,
    employeeEmployment: 0,
    laborWage: 0,
    socialTotal: 0,
    laborTotal: 0,
    notes: [],
  }
  if (slip.kind === 'contract') return share

  for (const item of slip.items) {
    if (item.section === 'earning') {
      if (item.category === 'pay' || item.category === 'commute') share.laborWage += item.amount
      continue
    }
    // 追加の法定控除（ADR 0043）: 表の率で会社負担の見込みを出す。明細の種類が「社会保険料」でなくても数える
    const extraRule = extraRuleFor(item.name, slip.year, slip.month)
    if (extraRule !== null) {
      if (item.category === 'social') share.employeeSocial += item.amount
      if (extraRule.employeeRate > 0 && extraRule.employerRate > 0) {
        share.extra += divideAndRound(item.amount * extraRule.employerRate, extraRule.employeeRate, 'round')
      }
      continue
    }
    if (item.category !== 'social') continue
    const part = socialPartOf(item.name)
    if (part === 'employment') {
      share.employeeEmployment += item.amount
      continue
    }
    share.employeeSocial += item.amount
    if (part === 'health') {
      share.health +=
        context.healthSplit === null || context.healthSplit.employerPercent === context.healthSplit.totalPercent / 2
          ? item.amount
          : divideAndRound(
              item.amount * Math.round(context.healthSplit.employerPercent * 1000),
              Math.round((context.healthSplit.totalPercent - context.healthSplit.employerPercent) * 1000),
              'round',
            )
    } else if (part === 'care') share.care += item.amount
    else if (part === 'child_support') share.childSupport += item.amount
    else if (part === 'pension') share.pension += item.amount
    else {
      // 名前で見分けられない社会保険料は、折半として数える
      share.health += item.amount
      share.notes.push(`「${item.name.trim()}」は保険の種類を名前で見分けられないため、会社も同じ額を負担するとして数えました`)
    }
  }

  // 子ども・子育て拠出金: 厚生年金の標準報酬 × 0.36% ＝ 厚生年金保険料の総額（本人負担 × 2）× 0.36 / 18.3
  if (share.pension > 0) {
    share.childContribution = divideAndRound(share.pension * 2 * CHILD_CONTRIBUTION_RATE, PENSION_RATE, 'round')
  }

  // 雇用保険: 本人から雇用保険料を引いている人だけ（役員・加入していない人は 0）
  if (share.employeeEmployment > 0) {
    const fiscalYear = fiscalYearOf(slip.year, slip.month)
    const employer = EMPLOYMENT_EMPLOYER_RATES.find((row) => row.fiscalYear === fiscalYear)
    if (employer === undefined) {
      share.notes.push(`${fiscalYear}年度の雇用保険の事業主負担率が未登録のため、会社負担の雇用保険料を出していません`)
    } else {
      share.employment = divideAndRound(share.laborWage * employer.rates[context.business], 100000, 'round')
    }
  }

  // 労災保険・一般拠出金: 役員以外のすべての雇用の人（雇用保険に入っていない人も）
  if (!context.officer && context.workersCompRate !== null && share.laborWage > 0) {
    share.workersComp = divideAndRound(share.laborWage * context.workersCompRate, 100000, 'round')
    share.generalContribution = divideAndRound(share.laborWage * GENERAL_CONTRIBUTION_RATE, 100000, 'round')
  }

  share.socialTotal = share.health + share.care + share.childSupport + share.pension + share.childContribution + share.extra
  share.laborTotal = share.employment + share.workersComp + share.generalContribution
  return share
}

// ---------------------------------------------------------------------------
// 集計
// ---------------------------------------------------------------------------

export interface EmployerTotals {
  health: number
  care: number
  childSupport: number
  pension: number
  childContribution: number
  extra: number
  employment: number
  workersComp: number
  generalContribution: number
  employeeSocial: number
  employeeEmployment: number
  laborWage: number
  socialTotal: number
  laborTotal: number
  people: number
}

export function sumEmployerShares(shares: readonly EmployerShare[]): EmployerTotals {
  const total: EmployerTotals = {
    health: 0,
    care: 0,
    childSupport: 0,
    pension: 0,
    childContribution: 0,
    extra: 0,
    employment: 0,
    workersComp: 0,
    generalContribution: 0,
    employeeSocial: 0,
    employeeEmployment: 0,
    laborWage: 0,
    socialTotal: 0,
    laborTotal: 0,
    people: new Set(shares.filter((share) => share.kind !== 'contract').map((share) => share.memberId)).size,
  }
  for (const share of shares) {
    total.health += share.health
    total.care += share.care
    total.childSupport += share.childSupport
    total.pension += share.pension
    total.childContribution += share.childContribution
    total.extra += share.extra
    total.employment += share.employment
    total.workersComp += share.workersComp
    total.generalContribution += share.generalContribution
    total.employeeSocial += share.employeeSocial
    total.employeeEmployment += share.employeeEmployment
    total.laborWage += share.laborWage
    total.socialTotal += share.socialTotal
    total.laborTotal += share.laborTotal
  }
  return total
}

/** 月末の日付（'YYYY-MM-DD'） */
function endOfMonth(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`
}

/**
 * 社会保険料を納める期限（'YYYY-MM-DD'。土日祝日なら翌営業日になる。ここでは動かさない）。
 *   保険料はその月の分を翌月末までに納める。
 *   給与: 翌月徴収（前月分を引く）なら、引いた月の末日。当月徴収なら、引いた月の翌月末
 *   賞与: 支払った月の分なので、翌月末
 */
export function socialDueDateOf(
  pay: { year: number; month: number },
  kind: 'salary' | 'bonus',
  collection: 'next_month' | 'same_month',
): string {
  if (kind === 'salary' && collection === 'next_month') return endOfMonth(pay.year, pay.month)
  return pay.month === 12 ? endOfMonth(pay.year + 1, 1) : endOfMonth(pay.year, pay.month + 1)
}
