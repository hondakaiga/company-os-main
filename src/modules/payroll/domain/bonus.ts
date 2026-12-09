/**
 * 賞与の控除を計算する（純粋関数）。ADR 0018 追記（2026-10-25）。
 *
 * 月の給与（calculate.ts）と同じく、出した金額は明細の控除の行に入るだけで、管理者が見て直してから保存する。
 *
 * 【社会保険料】賞与を払った月の分として、その賞与から引く（翌月徴収の会社でも同じ）
 *   標準賞与額 = 賞与の額の 1,000 円未満を切り捨て
 *   健康保険・介護保険・子ども・子育て支援金: 年度（4 月〜翌 3 月）の標準賞与額の累計 573 万円まで
 *   厚生年金: 同じ月に払った賞与の合計 150 万円まで
 *   資格を失った月（退職日の翌日の月）に払った賞与にはかからない
 *   産休中はかからない。育休中は、休業が連続して 1 か月を超えるときだけかからない
 *
 * 【雇用保険料】賞与の額 × 労働者負担率（支払日の年度）。役員はかからない
 *
 * 【所得税】
 *   ふつう: (賞与 − 社会保険料等) × 算出率（前月の社会保険料等控除後の給与等の金額と扶養の数で選ぶ）
 *   月額表を使う場合（算出率の表の備考 4。財務省告示第 115 号 第 3 項）
 *     - 前月の給与が無い（または社会保険料等以下）:
 *         (賞与 − 社会保険料等) ÷ 6 を月額表に当てはめた税額 × 6
 *     - 社会保険料等控除後の賞与が、前月の社会保険料等控除後の給与の 10 倍を超える:
 *         {月額表(前月の給与 + 賞与÷6) − 月額表(前月の給与)} × 6
 *     どちらも、賞与の計算の対象の期間が 6 か月を超えるときは 6 を 12 にする。
 *     月額表は、月の給与と同じ「電子計算機等を使用して計算する方法」（告示）で出す
 *   非居住者: 賞与の額 × 20.42%
 *
 * 【住民税】賞与からは引かない（特別徴収は毎月の給与から決まった額を引く）
 */

import { inferDeductionCategory } from '@/modules/payslips/domain/item-category'
import {
  coverageWarnings,
  formatMonth,
  formatRate,
  healthParts,
  insuranceStatus,
  parseDate,
  RATE_UNIT,
  roundInsurance,
  selectHealthRates,
  withholdingKou,
  type PayrollCompany,
  type PayrollLine,
  type PayrollProfile,
  type PayrollResult,
} from './calculate'
import { bonusLeaveExemption, LEAVE_KIND_LABELS, socialMembership } from './eligibility'
import {
  BONUS_HEALTH_ANNUAL_MAX,
  BONUS_PENSION_MONTHLY_MAX,
  EXTRA_DEDUCTION_RULES,
  BONUS_RATE_TABLES,
  EMPLOYMENT_RATES,
  NON_RESIDENT_RATE,
  PENSION_RATE,
  monthIndex,
} from './rates'
import { extraDeductionsFor } from './extra-deductions'

const YEN = new Intl.NumberFormat('ja-JP')

/** すでに払った（作った）この人の賞与。年度の累計と、同じ月の合計に使う */
export interface PriorBonus {
  payDate: string
  gross: number
}

export interface BonusInput {
  /** 賞与の額（支給の合計） */
  gross: number
  /** 'YYYY-MM-DD' */
  payDate: string | null
  /**
   * 前月の社会保険料等控除後の給与等の金額。
   * null は「前月の給与が無い」（月額表を使う）。
   */
  previousSalary: number | null
  /** 賞与の計算の対象の期間が 6 か月を超える（月額表を使うときに 12 で割る） */
  longPeriod: boolean
  /** この人の、ほかの賞与（作り直し中のこの明細は含めない） */
  priorBonuses: readonly PriorBonus[]
}

/** 標準賞与額（1,000 円未満切り捨て） */
export function standardBonusOf(gross: number): number {
  return Math.floor(Math.max(0, gross) / 1000) * 1000
}

/** 年度（4 月始まり） */
function fiscalYearOf(year: number, month: number): number {
  return month >= 4 ? year : year - 1
}

/**
 * 賞与の算出率（10 万分率）。表の年が無ければ null。
 * @param previousSalary 前月の社会保険料等控除後の給与等の金額（円・正の数）
 */
export function bonusRate(
  previousSalary: number,
  column: 'kou' | 'otsu',
  dependents: number,
  payYear: number,
): number | null {
  const table = BONUS_RATE_TABLES.find((item) => item.year === payYear)
  if (table === undefined) return null
  if (column === 'otsu') {
    let rate = table.otsuBelow
    for (const [lower, value] of table.otsu) {
      if (previousSalary >= lower * 1000) rate = value
    }
    return rate
  }
  const bounds = table.kou[Math.min(Math.max(0, Math.trunc(dependents)), 7)]!
  let index = 0
  bounds.forEach((lower, i) => {
    if (previousSalary >= lower * 1000) index = i + 1
  })
  return table.rates[index]!
}

export function calculateBonus(input: BonusInput, profile: PayrollProfile, company: PayrollCompany): PayrollResult {
  const gross = Math.trunc(input.gross)
  if (!Number.isFinite(gross) || gross <= 0) return { ok: false, message: '賞与の額を入れてください。' }
  const pay = input.payDate === null ? null : parseDate(input.payDate)
  if (pay === null) {
    return { ok: false, message: '支払日を入れてください（賞与は、払った月の料率・上限・税額表で計算します）。' }
  }
  const payMonth = { year: pay.year, month: pay.month }
  const payIndex = monthIndex(pay.year, pay.month)
  const fiscalYear = fiscalYearOf(pay.year, pay.month)

  const deductions: PayrollLine[] = []
  const basis: string[] = []
  const warnings: string[] = []
  const push = (name: string, amount: number): void => {
    if (amount > 0) deductions.push({ name, amount, category: inferDeductionCategory(name) })
  }

  const standard = standardBonusOf(gross)
  const priors = input.priorBonuses
    .map((prior) => ({ date: parseDate(prior.payDate), standard: standardBonusOf(prior.gross) }))
    .filter((prior): prior is { date: NonNullable<typeof prior.date>; standard: number } => prior.date !== null)
  const priorFiscal = priors
    .filter((prior) => fiscalYearOf(prior.date.year, prior.date.month) === fiscalYear)
    .reduce((sum, prior) => sum + prior.standard, 0)
  const priorSameMonth = priors
    .filter((prior) => monthIndex(prior.date.year, prior.date.month) === payIndex)
    .reduce((sum, prior) => sum + prior.standard, 0)

  warnings.push(...coverageWarnings(profile))

  // 1. 社会保険料
  let social = 0
  // 追加の法定控除（ADR 0043）に使う
  let healthInsured = false
  let pensionInsured = false
  let employmentInsured = false
  if (profile.socialInsurance) {
    const membership = socialMembership(payMonth, profile.socialAcquiredOn, profile.socialLostOn)
    const leave = membership.covered ? bonusLeaveExemption(payMonth, profile.leaves) : null
    if (!membership.covered) {
      basis.push(`${formatMonth(payMonth)}: ${membership.reason}`)
    } else if (leave !== null) {
      basis.push(
        `${formatMonth(payMonth)}: ${LEAVE_KIND_LABELS[leave.leave.kind]}（${leave.leave.startsOn}〜${leave.leave.endsOn ?? ''}）のため、賞与の社会保険料は免除です（雇用保険料はかかります）`,
      )
      if (leave.uncertain) {
        warnings.push(
          '育児休業の終了日が未定のため、免除として計算しました。賞与の保険料が免除になるのは、休業が連続して 1 か月を超えるときだけです。1 か月以内で終わったときは、計算し直してください。',
        )
      }
    } else {
      if (membership.note !== null) warnings.push(membership.note)
      const status = insuranceStatus(profile.birthDate, payMonth)
      if (profile.birthDate === null) {
        warnings.push('生年月日が未登録のため、介護保険料（40〜64 歳）は計算していません。')
      }
      basis.push(`標準賞与額 ${YEN.format(standard)} 円（賞与 ${YEN.format(gross)} 円の 1,000 円未満を切り捨て）`)

      if (status.health) {
        const room = Math.max(0, BONUS_HEALTH_ANNUAL_MAX - priorFiscal)
        const healthBase = Math.min(standard, room)
        if (priorFiscal > 0 || healthBase < standard) {
          basis.push(
            `健康保険の対象 ${YEN.format(healthBase)} 円（${fiscalYear}年度の累計の上限 ${YEN.format(BONUS_HEALTH_ANNUAL_MAX)} 円。この賞与より前の累計 ${YEN.format(priorFiscal)} 円）`,
          )
        }
        if (healthBase > 0) {
          const rates = selectHealthRates(payMonth, profile, company, status.care)
          if (!rates.ok) return rates
          basis.push(...rates.basis)
          warnings.push(...rates.warnings)
          const parts = healthParts(healthBase, rates, status.care)
          push('健康保険料', parts.health)
          push('子ども・子育て支援金', parts.support)
          push('介護保険料', parts.care)
          social += parts.total
          healthInsured = true
          if (status.care) basis.push('介護保険の対象（40〜64 歳）')
        }
      } else {
        basis.push('75 歳以上のため健康保険料はかかりません（後期高齢者医療）')
      }

      if (status.pension) {
        const room = Math.max(0, BONUS_PENSION_MONTHLY_MAX - priorSameMonth)
        const pensionBase = Math.min(standard, room)
        const pension = roundInsurance(pensionBase * PENSION_RATE, RATE_UNIT * 2)
        push('厚生年金保険料', pension)
        social += pension
        pensionInsured = true
        basis.push(
          `厚生年金 ${formatRate(PENSION_RATE)}（対象 ${YEN.format(pensionBase)} 円。1 か月の上限 ${YEN.format(BONUS_PENSION_MONTHLY_MAX)} 円${priorSameMonth > 0 ? `・同じ月のほかの賞与 ${YEN.format(priorSameMonth)} 円` : ''}）`,
        )
      } else {
        basis.push('70 歳以上のため厚生年金保険料はかかりません')
      }
      warnings.push(
        '賞与を払ったら、5 日以内に年金事務所へ「賞与支払届」を出してください（社会保険料は届けた標準賞与額で決まります）。',
      )
      if (priorFiscal === 0) {
        warnings.push(
          `健康保険の年度の上限（${YEN.format(BONUS_HEALTH_ANNUAL_MAX)} 円）は、このアプリで作った賞与の明細だけで数えています。同じ年度に転職前の会社（同じ健康保険）で賞与を受けていた人は、その分も数えるため確かめてください。`,
        )
      }
    }
  }

  // 2. 雇用保険料（支払日の年度）。役員はかからない
  if (profile.isOfficer) {
    basis.push('役員のため雇用保険料はかかりません')
  } else if (profile.employmentInsurance) {
    const table = EMPLOYMENT_RATES.find((item) => item.fiscalYear === fiscalYear)
    if (table === undefined) {
      return {
        ok: false,
        message: `${fiscalYear}年度の雇用保険料率がまだ登録されていません。今回は控除を手で入れてください。`,
      }
    }
    const rate = table.rates[company.employmentBusiness]
    const amount = roundInsurance(gross * rate, RATE_UNIT)
    push('雇用保険料', amount)
    social += amount
    employmentInsured = true
    basis.push(`雇用保険 ${formatRate(rate)}（${fiscalYear}年度・賞与 ${YEN.format(gross)} 円に対して）`)
  }

  // 2-2. 追加の法定控除（表が空なら何もしない。ADR 0043）。かける額の「標準の額」は標準賞与額
  const extra = extraDeductionsFor({
    rules: EXTRA_DEDUCTION_RULES,
    month: payMonth,
    insured: { health: healthInsured, pension: pensionInsured, employment: employmentInsured },
    standard,
    gross,
  })
  deductions.push(...extra.lines)
  social += extra.socialAmount
  basis.push(...extra.basis)

  // 3. 所得税
  const afterSocial = Math.max(0, gross - social)
  if (profile.nonResident) {
    push('所得税', Math.floor((gross * NON_RESIDENT_RATE) / RATE_UNIT))
    basis.push(`所得税 非居住者 20.42%（賞与 ${YEN.format(gross)} 円に対して。社会保険料は差し引きません）`)
    return { ok: true, deductions, basis, warnings }
  }

  if (profile.withholdingColumn === 'hei') {
    // 丙欄（日雇い）の人の賞与は、ふつうの賞与の算出率の表を使わない別の計算になる
    warnings.push(
      '丙欄（日雇い・短期の雇用）の方の賞与の所得税は、自動では出せません。国税庁の「源泉徴収税額表」の丙欄の賞与の説明に沿って出し、「所得税」の行を足してください（迷ったら税理士に確認してください）。',
    )
    return { ok: true, deductions, basis, warnings }
  }

  const previous = input.previousSalary === null ? 0 : Math.max(0, Math.trunc(input.previousSalary))
  const divisor = input.longPeriod ? 12 : 6
  const useMonthly = previous <= 0 || afterSocial > previous * 10
  const column = profile.withholdingColumn

  if (!useMonthly) {
    const rate = bonusRate(previous, column, profile.dependents, pay.year)
    if (rate === null) {
      return {
        ok: false,
        message: `${pay.year}年分の賞与の算出率の表がまだ登録されていません。今回は所得税を手で入れてください。`,
      }
    }
    push('所得税', Math.floor((afterSocial * rate) / RATE_UNIT))
    basis.push(
      `所得税 ${pay.year}年分 賞与の算出率 ${formatRate(rate)}（${column === 'kou' ? `甲欄・扶養親族等 ${profile.dependents} 人` : '乙欄'}・前月の社会保険料等控除後の給与 ${YEN.format(previous)} 円）× 社会保険料等控除後の賞与 ${YEN.format(afterSocial)} 円`,
    )
  } else if (column === 'otsu') {
    warnings.push(
      `${previous <= 0 ? '前月の給与が無い' : '賞与が前月の給与の 10 倍を超える'}ため、所得税は月額表の乙欄で出す必要があり、自動では出せません。月額表を見て「所得税」の行を足してください。`,
    )
  } else {
    const share = Math.floor(afterSocial / divisor)
    const withShare = withholdingKou(previous + share, profile.dependents, pay.year)
    const withoutShare = previous > 0 ? withholdingKou(previous, profile.dependents, pay.year) : 0
    if (withShare === null || withoutShare === null) {
      return {
        ok: false,
        message: `${pay.year}年分の源泉徴収税額表がまだ登録されていません。今回は所得税を手で入れてください。`,
      }
    }
    push('所得税', (withShare - withoutShare) * divisor)
    basis.push(
      previous <= 0
        ? `所得税 前月の給与が無いため月額表で計算（社会保険料等控除後の賞与 ${YEN.format(afterSocial)} 円 ÷ ${divisor} を甲欄・扶養親族等 ${profile.dependents} 人に当てはめた税額 × ${divisor}）`
        : `所得税 賞与が前月の給与（社会保険料等控除後 ${YEN.format(previous)} 円）の 10 倍を超えるため月額表で計算（{月額表(前月の給与 + 賞与 ÷ ${divisor}) − 月額表(前月の給与)} × ${divisor}）`,
    )
  }
  if (input.previousSalary === null) {
    warnings.push(
      '前月の給与が見つからなかったため、「前月の給与が無い」として計算しました。前月に給与を払っているときは、その額（社会保険料等を引いた額）を入れて計算し直してください。',
    )
  }

  return { ok: true, deductions, basis, warnings }
}
