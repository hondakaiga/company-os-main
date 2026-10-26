/**
 * 年末調整の画面・確定・源泉徴収票が使う読み込み（2026-10-26・ADR 0026）。
 * 画面・確定・PDF で同じ数字を出すため、明細の集め方をここ 1 か所にする。
 */

import 'server-only'

import { listSentSlips } from '@/modules/payslips/repository'

import { EMPTY_PAYROLL_PROFILE, type PayrollProfile } from './domain/calculate'
import type { PaidSlip } from './domain/ledger'
import {
  EMPTY_DECLARATION,
  calculateYearEnd,
  yearEndPayrollOf,
  type YearEndDeclaration,
  type YearEndOutcome,
  type YearEndPayroll,
} from './domain/year-end'
import { getPayrollProfile, listPayrollProfiles } from './repository'
import { getYearEnd, listYearEnds, type YearEndRecord } from './year-end-repository'

export interface MemberYearEnd {
  memberId: string
  profile: PayrollProfile
  record: YearEndRecord | null
  payroll: YearEndPayroll
  /** いまの申告内容と明細で計算した結果 */
  outcome: YearEndOutcome
  /** 確定した後に、明細（総額・所得税・社会保険料）が変わった */
  stale: boolean
}

function yearSlips(organizationId: string, year: number, memberId?: string): Promise<PaidSlip[]> {
  return listSentSlips(organizationId, {
    from: `${year}-01-01`,
    to: `${year + 1}-01-01`,
    kinds: ['salary', 'bonus'],
    scope: 'current',
    ...(memberId !== undefined ? { memberId } : {}),
  })
}

export function evaluateYearEnd(
  year: number,
  memberId: string,
  profile: PayrollProfile,
  record: YearEndRecord | null,
  slips: readonly PaidSlip[],
  declarationOverride?: YearEndDeclaration,
): MemberYearEnd {
  const payroll = yearEndPayrollOf(slips)
  const declaration = declarationOverride ?? record?.declaration ?? EMPTY_DECLARATION
  const outcome = calculateYearEnd({
    year,
    paid: payroll.paid,
    withheld: payroll.withheld,
    socialPayroll: payroll.socialPayroll,
    declaration,
    column: profile.withholdingColumn,
    nonResident: profile.nonResident,
    retiredOn: profile.retiredOn,
  })
  const finalized = record?.status === 'finalized' ? record.result : null
  const stale =
    finalized !== null &&
    outcome.ok &&
    (finalized.paid !== outcome.result.paid ||
      finalized.withheld !== outcome.result.withheld ||
      finalized.socialPayroll !== outcome.result.socialPayroll)
  return { memberId, profile, record, payroll, outcome, stale }
}

export async function loadMemberYearEnd(organizationId: string, memberId: string, year: number): Promise<MemberYearEnd & { slips: PaidSlip[] }> {
  const [profile, record, slips] = await Promise.all([
    getPayrollProfile(organizationId, memberId),
    getYearEnd(organizationId, memberId, year),
    yearSlips(organizationId, year, memberId),
  ])
  return { ...evaluateYearEnd(year, memberId, profile, record, slips), slips }
}

/** 会社の全員分（雇用の人だけ。給与の設定で業務委託の人は除く） */
export async function loadCompanyYearEnd(organizationId: string, year: number): Promise<{
  members: Map<string, MemberYearEnd>
  contractSlips: PaidSlip[]
}> {
  const [profiles, records, slips, contractSlips] = await Promise.all([
    listPayrollProfiles(organizationId),
    listYearEnds(organizationId, year),
    yearSlips(organizationId, year),
    listSentSlips(organizationId, { from: `${year}-01-01`, to: `${year + 1}-01-01`, kinds: ['contract'] }),
  ])
  const byMember = new Map<string, PaidSlip[]>()
  for (const slip of slips) byMember.set(slip.memberId, [...(byMember.get(slip.memberId) ?? []), slip])
  const ids = new Set([...byMember.keys(), ...records.keys()])
  const members = new Map<string, MemberYearEnd>()
  for (const id of ids) {
    const profile = profiles.get(id) ?? EMPTY_PAYROLL_PROFILE
    if (profile.employmentType === 'contractor') continue
    members.set(id, evaluateYearEnd(year, id, profile, records.get(id) ?? null, byMember.get(id) ?? []))
  }
  return { members, contractSlips }
}
