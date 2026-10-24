/**
 * 人ごとの給与計算の設定（member_payroll_profiles）の読み書き。031・ADR 0018。
 *
 * 【見られるのは admin 以上だけ】
 *   RLS がそう絞る。生年月日・住民税額は個人の情報で、閲覧専用の人にも見せない。
 */

import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type { OrganizationSettings } from '@/modules/organizations/settings'

import {
  EMPTY_PAYROLL_PROFILE,
  WITHHOLDING_COLUMNS,
  type PayrollCompany,
  type PayrollProfile,
  type WithholdingColumn,
} from './domain/calculate'
import { CONTRACT_WITHHOLDINGS, isPrefecture, type ContractWithholding } from './domain/rates'

interface ProfileRow {
  member_id: string
  birth_date: string | null
  social_insurance: boolean
  health_prefecture: string | null
  employment_insurance: boolean
  standard_monthly: number | null
  withholding_column: string
  dependents: number
  resident_tax_june: number
  resident_tax_monthly: number
  contract_withholding: string
}

const COLUMNS =
  'member_id, birth_date, social_insurance, health_prefecture, employment_insurance, standard_monthly, withholding_column, dependents, resident_tax_june, resident_tax_monthly, contract_withholding'

function toProfile(row: ProfileRow): PayrollProfile {
  return {
    birthDate: row.birth_date,
    socialInsurance: row.social_insurance,
    healthPrefecture: isPrefecture(row.health_prefecture) ? row.health_prefecture : null,
    employmentInsurance: row.employment_insurance,
    standardMonthly: row.standard_monthly,
    withholdingColumn: (WITHHOLDING_COLUMNS as readonly string[]).includes(row.withholding_column)
      ? (row.withholding_column as WithholdingColumn)
      : 'kou',
    dependents: row.dependents,
    residentTaxJune: row.resident_tax_june,
    residentTaxMonthly: row.resident_tax_monthly,
    contractWithholding: (CONTRACT_WITHHOLDINGS as readonly string[]).includes(
      row.contract_withholding,
    )
      ? (row.contract_withholding as ContractWithholding)
      : 'none',
  }
}

/** 会社の全員分。登録していない人は返さない（呼び出し側で EMPTY_PAYROLL_PROFILE を使う）。 */
export async function listPayrollProfiles(
  organizationId: string,
): Promise<Map<string, PayrollProfile>> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('member_payroll_profiles')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
  if (error) throw new Error(`給与設定を読めませんでした: ${error.message}`)
  return new Map((data ?? []).map((row) => [row.member_id, toProfile(row as ProfileRow)]))
}

export async function getPayrollProfile(
  organizationId: string,
  memberId: string,
): Promise<PayrollProfile> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('member_payroll_profiles')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .maybeSingle()
  if (error) throw new Error(`給与設定を読めませんでした: ${error.message}`)
  return data === null ? EMPTY_PAYROLL_PROFILE : toProfile(data as ProfileRow)
}

export async function upsertPayrollProfile(
  organizationId: string,
  userId: string,
  memberId: string,
  profile: PayrollProfile,
): Promise<void> {
  const supabase = await createClient()
  const values = {
    birth_date: profile.birthDate,
    social_insurance: profile.socialInsurance,
    health_prefecture: profile.healthPrefecture,
    employment_insurance: profile.employmentInsurance,
    standard_monthly: profile.standardMonthly,
    withholding_column: profile.withholdingColumn,
    dependents: profile.dependents,
    resident_tax_june: profile.residentTaxJune,
    resident_tax_monthly: profile.residentTaxMonthly,
    contract_withholding: profile.contractWithholding,
    updated_by: userId,
  }

  // upsert だと 2 回目以降に created_by（最初に登録した人）を上書きしてしまうため分ける
  const { data: existing, error: readError } = await supabase
    .from('member_payroll_profiles')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .maybeSingle()
  if (readError) throw new Error(`給与設定を読めませんでした: ${readError.message}`)

  const { error } =
    existing === null
      ? await supabase.from('member_payroll_profiles').insert({
          organization_id: organizationId,
          member_id: memberId,
          ...values,
          created_by: userId,
        })
      : await supabase
          .from('member_payroll_profiles')
          .update(values)
          .eq('organization_id', organizationId)
          .eq('id', existing.id)
  if (error) throw new Error(`給与設定を保存できませんでした: ${error.message}`)
}

/** 会社設定から給与計算の前提を取り出す。 */
export function payrollCompanyOf(settings: OrganizationSettings): PayrollCompany {
  return {
    prefecture: isPrefecture(settings.payroll_prefecture) ? settings.payroll_prefecture : null,
    healthRatePercent: settings.payroll_health_rate_percent,
    careRatePercent: settings.payroll_care_rate_percent,
    employmentBusiness: settings.payroll_employment_business,
    collection: settings.payroll_social_collection,
  }
}
