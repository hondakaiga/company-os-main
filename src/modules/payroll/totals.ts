/**
 * 「集計・納付」の画面と CSV が使う読み込み（2026-10-26）。画面と CSV で同じ数字を出すため 1 か所にする。
 */

import 'server-only'

import type { OrganizationSettings } from '@/modules/organizations/settings'
import { listSentSlips } from '@/modules/payslips/repository'
import { formatYearMonth, nextYearMonth, type YearMonth } from '@/modules/shared/domain/month'

import {
  employerShareOf,
  fiscalYearOf,
  socialDueDateOf,
  sumEmployerShares,
  type EmployerShare,
  type EmployerTotals,
} from './domain/employer'
import type { PaidSlip } from './domain/ledger'
import {
  buildPayrollJournal,
  buildResidentTaxList,
  buildWithholdingSummary,
  dueDateOf,
  journalAccountsOf,
  specialPeriodOf,
  type JournalEntry,
  type ResidentTaxCity,
  type WithholdingSummary,
} from './domain/totals'
import { listPayrollProfiles } from './repository'

export interface PayrollTotals {
  month: YearMonth
  slips: PaidSlip[]
  journal: JournalEntry[]
  withholding: {
    summary: WithholdingSummary
    /** 納期の特例のときは半年分。そうでなければ month と同じ */
    period: { from: YearMonth; to: YearMonth }
    due: string
    /** 業務委託の報酬（納期の特例の対象外。毎月） */
    contract: WithholdingSummary['contract']
    contractDue: string
  }
  resident: {
    cities: ResidentTaxCity[]
    period: { from: YearMonth; to: YearMonth }
    due: string
  }
  /** 会社負担の社会保険料・労働保険料の見込み（041） */
  employer: {
    /** この月に払った給与・賞与ごとの、社会保険料の納付の見込み */
    social: Array<{ kind: 'salary' | 'bonus'; totals: EmployerTotals; due: string }>
    /** この月の会社負担の合計（社会保険・労働保険） */
    month: EmployerTotals
    /** 年度（4 月〜）の労働保険料の見込み（この月までに払った分） */
    labor: { fiscalYear: number; totals: EmployerTotals; workersCompSet: boolean }
    notes: string[]
  }
}

function startOf(value: YearMonth): string {
  return `${formatYearMonth(value)}-01`
}

async function slipsBetween(organizationId: string, from: YearMonth, to: YearMonth): Promise<PaidSlip[]> {
  return listSentSlips(organizationId, {
    from: startOf(from),
    to: startOf(nextYearMonth(to)),
    kinds: ['salary', 'bonus', 'contract'],
  })
}

export async function loadPayrollTotals(
  organizationId: string,
  settings: OrganizationSettings,
  month: YearMonth,
): Promise<PayrollTotals> {
  const withholdingSpecial = settings.payroll_withholding_special_due
  const residentSpecial = settings.payroll_resident_special_due
  const withholdingPeriod = withholdingSpecial ? specialPeriodOf(month, 'income_tax') : { from: month, to: month }
  const residentPeriod = residentSpecial ? specialPeriodOf(month, 'resident_tax') : { from: month, to: month }

  const fiscalYear = fiscalYearOf(month.year, month.month)
  const fiscalStart = { year: fiscalYear, month: 4 }
  const [slips, withholdingSlips, residentSlips, profiles, fiscalSlips] = await Promise.all([
    slipsBetween(organizationId, month, month),
    withholdingSpecial ? slipsBetween(organizationId, withholdingPeriod.from, withholdingPeriod.to) : null,
    residentSpecial ? slipsBetween(organizationId, residentPeriod.from, residentPeriod.to) : null,
    listPayrollProfiles(organizationId),
    // 労働保険は年度（4 月〜翌 3 月）でまとめて納める。対象月が年度に入る明細（支払日で区切る）
    slipsBetween(organizationId, fiscalStart, month),
  ])

  const officers = new Set([...profiles.entries()].filter(([, profile]) => profile.isOfficer).map(([id]) => id))
  const monthly = buildWithholdingSummary(slips)

  // 会社負担の見込み
  const healthSplit =
    settings.payroll_health_rate_percent !== null && settings.payroll_health_employer_rate_percent !== null
      ? { totalPercent: settings.payroll_health_rate_percent, employerPercent: settings.payroll_health_employer_rate_percent }
      : null
  const workersCompRate =
    settings.payroll_workers_comp_rate_permille === null ? null : Math.round(settings.payroll_workers_comp_rate_permille * 100)
  const shareOf = (slip: PaidSlip): EmployerShare =>
    employerShareOf(slip, {
      officer: officers.has(slip.memberId),
      business: settings.payroll_employment_business,
      workersCompRate,
      healthSplit,
    })
  const shares = new Map(slips.map((slip) => [slip.id, shareOf(slip)]))
  const fiscalShares = fiscalSlips
    .filter((slip) => fiscalYearOf(slip.year, slip.month) === fiscalYear)
    .map(shareOf)
  const notes = [...new Set([...shares.values()].flatMap((share) => share.notes))]
  return {
    month,
    slips,
    journal: buildPayrollJournal(slips, officers, journalAccountsOf(settings.payroll_journal_accounts), shares),
    withholding: {
      summary: withholdingSlips === null ? monthly : buildWithholdingSummary(withholdingSlips),
      period: withholdingPeriod,
      due: dueDateOf(month, 'income_tax', withholdingSpecial),
      contract: monthly.contract,
      contractDue: dueDateOf(month, 'income_tax', false),
    },
    resident: {
      cities: buildResidentTaxList(residentSlips ?? slips, (memberId) => profiles.get(memberId)?.residentCity ?? null),
      period: residentPeriod,
      due: dueDateOf(month, 'resident_tax', residentSpecial),
    },
    employer: {
      social: (['salary', 'bonus'] as const)
        .map((kind) => ({
          kind,
          totals: sumEmployerShares([...shares.values()].filter((share) => share.kind === kind)),
          due: socialDueDateOf(month, kind, settings.payroll_social_collection),
        }))
        .filter((row) => row.totals.people > 0),
      month: sumEmployerShares([...shares.values()]),
      labor: { fiscalYear, totals: sumEmployerShares(fiscalShares), workersCompSet: workersCompRate !== null },
      notes,
    },
  }
}
