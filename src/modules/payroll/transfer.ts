/**
 * 給与の振込データ（全銀形式）に入れる明細を集める（041・ADR 0027）。画面とダウンロードで同じものを使う。
 *
 * 支払日が同じ明細（給与・賞与・業務委託。対象月は問わない）を 1 つのファイルにする。
 * 破棄したもの・訂正版を作った元の明細・差引支給額が 0 円のものは入れない。
 * 送る前の明細も入れる（振込は支払日の数日前に予約するため）。送る前の件数は画面に出す。
 */

import 'server-only'

import { listMembers } from '@/modules/members/repository'
import { listPayslips, type Payslip } from '@/modules/payslips/repository'

import type { PayeeAccount } from './domain/zengin'
import { listPayeeAccounts } from './repository'

export interface TransferGroup {
  payDate: string
  slips: Array<{ slip: Payslip; name: string; payee: PayeeAccount | null }>
  total: number
  unsent: number
  missing: Array<{ memberId: string; name: string }>
}

export async function loadTransferGroups(organizationId: string, payDates: readonly string[]): Promise<TransferGroup[]> {
  if (payDates.length === 0) return []
  const [slips, payees, members] = await Promise.all([
    listPayslips(organizationId, { payDates, limit: 5000 }),
    listPayeeAccounts(organizationId),
    listMembers(organizationId),
  ])
  const nameOf = new Map(members.map((member) => [member.id, member.displayName ?? member.invitedEmail]))
  return [...payDates].sort().map((payDate) => {
    const target = slips.filter(
      (slip) =>
        slip.payDate === payDate &&
        slip.status !== 'discarded' &&
        slip.supersededBy === null &&
        slip.netTotal > 0,
    )
    const rows = target.map((slip) => ({
      slip,
      name: nameOf.get(slip.memberId) ?? slip.recipient.name,
      payee: payees.get(slip.memberId) ?? null,
    }))
    const missing = new Map<string, string>()
    for (const row of rows) if (row.payee === null) missing.set(row.slip.memberId, row.name)
    return {
      payDate,
      slips: rows,
      total: rows.reduce((acc, row) => acc + row.slip.netTotal, 0),
      unsent: rows.filter((row) => row.slip.status !== 'sent').length,
      missing: [...missing.entries()].map(([memberId, name]) => ({ memberId, name })),
    }
  })
}
