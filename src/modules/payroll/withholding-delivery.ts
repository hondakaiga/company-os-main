/**
 * 源泉徴収票の中身を集める（PDF のダウンロードと、本人の画面への交付で同じものを使う。041・ADR 0027）。
 *
 * 確定した年末調整があればその結果で、無ければこの会社が払った額と徴収した税額だけで作る。
 */

import 'server-only'

import { listMembers } from '@/modules/members/repository'
import { loadOrganizationProfile } from '@/modules/payslips/profile'

import { buildWithholdingSlipModel, type WithholdingSlipModel } from './domain/withholding-slip'
import { loadMemberYearEnd } from './year-end'

export type PreparedWithholdingSlip =
  | { ok: true; model: WithholdingSlipModel; name: string; adjusted: boolean }
  | { ok: false; message: string; status: number }

export async function prepareWithholdingSlip(
  organizationId: string,
  memberId: string,
  year: number,
): Promise<PreparedWithholdingSlip> {
  const members = await listMembers(organizationId)
  const member = members.find((item) => item.id === memberId)
  if (member === undefined) return { ok: false, message: 'メンバーが見つかりません。', status: 404 }

  const [loaded, organization] = await Promise.all([
    loadMemberYearEnd(organizationId, memberId, year),
    loadOrganizationProfile(organizationId),
  ])
  if (loaded.payroll.count === 0) {
    return { ok: false, message: `${year}年に支払日がある給与・賞与の明細がありません。`, status: 404 }
  }

  const { profile, record, payroll, slips } = loaded
  const finalized = record?.status === 'finalized' && record.result !== null ? record : null
  const name = member.displayName ?? member.invitedEmail
  const settings = organization.settings
  const model = buildWithholdingSlipModel({
    year,
    recipient: { name, kana: profile.nameKana, address: profile.address, birthDate: profile.birthDate, employeeCode: member.employeeCode },
    payer: {
      name: organization.legalName ?? organization.name,
      address:
        [settings.postal_code !== null ? `〒${settings.postal_code}` : null, settings.address]
          .filter((value) => value !== null)
          .join(' ') || null,
      tel: settings.tel,
    },
    payroll: {
      paid: payroll.paid,
      withheld: payroll.withheld,
      socialPayroll: payroll.socialPayroll,
      hasBonus: slips.some((slip) => slip.kind === 'bonus'),
    },
    adjusted: finalized === null ? null : { result: finalized.result!, declaration: finalized.declaration },
    column: profile.withholdingColumn,
    hiredOn: profile.hiredOn,
    retiredOn: profile.retiredOn,
  })
  return { ok: true, model, name, adjusted: finalized !== null }
}
