/**
 * 個人の給与計算の設定（member_payroll_profiles）の読み書き。031・ADR 0018。
 *
 * 【見られるのは admin 以上だけ】
 *   RLS がそう絞る。生年月日・住民税額は個人の情報で、閲覧専用の人にも見せない。
 */

import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type { Json } from '@/lib/supabase/database.types'
import type { OrganizationSettings } from '@/modules/organizations/settings'

import {
  EMPTY_PAYROLL_PROFILE,
  WITHHOLDING_COLUMNS,
  type PayrollCompany,
  type PayrollProfile,
  type WithholdingColumn,
} from './domain/calculate'
import { COMMUTE_METHODS, type CommuteMethod } from './domain/commute'
import {
  readLeaves,
  readResidentTaxTable,
  readStandardHistory,
  writeLeaves,
  writeResidentTaxTable,
  writeStandardHistory,
} from './domain/profile-json'
import { CONTRACT_WITHHOLDINGS, isPrefecture, type ContractWithholding } from './domain/rates'
import { readPayee, type PayeeAccount } from './domain/zengin'

interface ProfileRow {
  member_id: string
  employment_type: string | null
  registration_number: string | null
  trade_name: string | null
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
  is_officer: boolean
  non_resident: boolean
  commute_method: string
  commute_distance_km: number | string | null
  commute_transit_monthly: number
  commute_parking_monthly: number
  social_acquired_on: string | null
  social_lost_on: string | null
  standard_history: unknown
  leaves: unknown
  resident_tax_table: unknown
  name_kana: string | null
  gender: string | null
  address: string | null
  hired_on: string | null
  retired_on: string | null
  resident_city: string | null
}

const COLUMNS =
  'member_id, employment_type, registration_number, trade_name, birth_date, social_insurance, health_prefecture, employment_insurance, standard_monthly, withholding_column, dependents, resident_tax_june, resident_tax_monthly, contract_withholding, is_officer, non_resident, commute_method, commute_distance_km, commute_transit_monthly, commute_parking_monthly, social_acquired_on, social_lost_on, standard_history, leaves, resident_tax_table, name_kana, gender, address, hired_on, retired_on, resident_city'

function toProfile(row: ProfileRow): PayrollProfile {
  return {
    employmentType: row.employment_type === 'employee' || row.employment_type === 'contractor' ? row.employment_type : null,
    registrationNumber: row.registration_number,
    tradeName: row.trade_name,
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
    isOfficer: row.is_officer,
    nonResident: row.non_resident,
    commute: {
      method: (COMMUTE_METHODS as readonly string[]).includes(row.commute_method)
        ? (row.commute_method as CommuteMethod)
        : 'unset',
      // numeric は文字列で返ることがある
      distanceKm: row.commute_distance_km === null ? null : Number(row.commute_distance_km),
      transitMonthly: row.commute_transit_monthly,
      parkingMonthly: row.commute_parking_monthly,
    },
    socialAcquiredOn: row.social_acquired_on,
    socialLostOn: row.social_lost_on,
    standardHistory: readStandardHistory(row.standard_history),
    leaves: readLeaves(row.leaves),
    residentTaxTable: readResidentTaxTable(row.resident_tax_table),
    nameKana: row.name_kana,
    gender: row.gender === 'male' || row.gender === 'female' ? row.gender : null,
    address: row.address,
    hiredOn: row.hired_on,
    retiredOn: row.retired_on,
    residentCity: row.resident_city,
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
    employment_type: profile.employmentType,
    registration_number: profile.registrationNumber,
    trade_name: profile.tradeName,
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
    is_officer: profile.isOfficer,
    non_resident: profile.nonResident,
    commute_method: profile.commute.method,
    commute_distance_km: profile.commute.distanceKm,
    commute_transit_monthly: profile.commute.transitMonthly,
    commute_parking_monthly: profile.commute.parkingMonthly,
    social_acquired_on: profile.socialAcquiredOn,
    social_lost_on: profile.socialLostOn,
    standard_history: writeStandardHistory(profile.standardHistory),
    leaves: writeLeaves(profile.leaves),
    resident_tax_table: writeResidentTaxTable(profile.residentTaxTable),
    name_kana: profile.nameKana,
    gender: profile.gender,
    address: profile.address,
    hired_on: profile.hiredOn,
    retired_on: profile.retiredOn,
    resident_city: profile.residentCity,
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

// ---------------------------------------------------------------------------
// 給与の振込先（041）。個人の給与設定とは別に読み書きする（設定の画面の別の欄から保存するため）
// ---------------------------------------------------------------------------

export async function listPayeeAccounts(organizationId: string): Promise<Map<string, PayeeAccount>> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('member_payroll_profiles')
    .select('member_id, payee_account')
    .eq('organization_id', organizationId)
    .not('payee_account', 'is', null)
  if (error) throw new Error(`振込先を読めませんでした: ${error.message}`)
  const result = new Map<string, PayeeAccount>()
  for (const row of data ?? []) {
    const payee = readPayee(row.payee_account)
    if (payee !== null) result.set(row.member_id, payee)
  }
  return result
}

/** 振込先を保存する（null で消す）。給与設定の行が無ければ作る（ほかの欄は既定のまま） */
export async function savePayeeAccount(
  organizationId: string,
  userId: string,
  memberId: string,
  payee: PayeeAccount | null,
): Promise<void> {
  const supabase = await createClient()
  const value = payee as unknown as Json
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
          payee_account: value,
          created_by: userId,
          updated_by: userId,
        })
      : await supabase
          .from('member_payroll_profiles')
          .update({ payee_account: value, updated_by: userId })
          .eq('organization_id', organizationId)
          .eq('id', existing.id)
  if (error) throw new Error(`振込先を保存できませんでした: ${error.message}`)
}
