/**
 * 「集計・納付」の画面と CSV が使う読み込み（2026-10-26）。画面と CSV で同じ数字を出すため 1 か所にする。
 */

import 'server-only'

import type { OrganizationSettings } from '@/modules/organizations/settings'
import { listSentSlips } from '@/modules/payslips/repository'
import { formatYearMonth, nextYearMonth, type YearMonth } from '@/modules/shared/domain/month'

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

  const [slips, withholdingSlips, residentSlips, profiles] = await Promise.all([
    slipsBetween(organizationId, month, month),
    withholdingSpecial ? slipsBetween(organizationId, withholdingPeriod.from, withholdingPeriod.to) : null,
    residentSpecial ? slipsBetween(organizationId, residentPeriod.from, residentPeriod.to) : null,
    listPayrollProfiles(organizationId),
  ])

  const officers = new Set([...profiles.entries()].filter(([, profile]) => profile.isOfficer).map(([id]) => id))
  const monthly = buildWithholdingSummary(slips)
  return {
    month,
    slips,
    journal: buildPayrollJournal(slips, officers, journalAccountsOf(settings.payroll_journal_accounts)),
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
  }
}
