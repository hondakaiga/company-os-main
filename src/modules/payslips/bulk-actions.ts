'use server'

/**
 * 月の明細をまとめて作る（2026-10-27・ADR 0027）。
 *
 * 1 回の呼び出しで 1 人分だけ作る。画面（月の一覧）が選んだ人の分を順に呼び、進み具合を出す。
 *   - 1 回で全員分を作ると、人数が多い会社で時間切れになったとき、どこまで作れたか分からない
 *   - 1 人ずつなら、失敗した人だけ理由を出して、ほかの人の分は作れる
 * 作った明細は「送信待ち」になるだけで、送信はしない（中身を確かめてから送る）。
 * 同じ人・同じ月・同じ種類の明細が既にあれば、DB の一意インデックスで作られない（二重に作らない）。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { calculatePayroll } from '@/modules/payroll/domain/calculate'
import { RULES_REVIEW_BY, formatPlainDate, rulesReviewState } from '@/modules/payroll/domain/rates'
import { getPayrollProfile, payrollCompanyOf } from '@/modules/payroll/repository'

import { calculationBaseOf, carryOverItems, replaceAutoDeductions, shiftPayDate } from './domain/bulk'
import { PAYSLIP_KIND_LABELS, checkPayslipItems, describePayslipReason, kindsFor } from './domain/payslip'
import { findPreviousPayslip, savePayslip } from './repository'

export type BulkCreateResult =
  | { ok: true; payslipId: string; netTotal: number; payDate: string | null; notes: string[] }
  | { ok: false; message: string }

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function createPayslipFromPreviousAction(input: {
  memberId: string
  kind: 'salary' | 'contract'
  year: number
  month: number
  /** そろえる支払日。null なら前回の支払日を同じ月数だけずらす */
  payDate: string | null
  /** 控除を計算し直すか（false なら前回の額のまま） */
  recalculate: boolean
}): Promise<BulkCreateResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')
  if (!context.settings.payslip_enabled) return { ok: false, message: '給与明細の機能が使えない設定です。' }

  if (input.kind !== 'salary' && input.kind !== 'contract') {
    return { ok: false, message: 'まとめて作れるのは給与明細書と支払明細書です。賞与は 1 人ずつ作ってください。' }
  }
  if (!Number.isInteger(input.year) || !Number.isInteger(input.month) || input.month < 1 || input.month > 12) {
    return { ok: false, message: '対象の年月が正しくありません。' }
  }
  if (input.payDate !== null && !isDate(input.payDate)) return { ok: false, message: '支払日を正しく入れてください。' }

  const profile = await getPayrollProfile(context.organizationId, input.memberId)
  if (!kindsFor(profile.employmentType, false).includes(input.kind)) {
    return {
      ok: false,
      message: `個人の給与設定が「${profile.employmentType === 'contractor' ? '業務委託' : '雇用'}」のため、${PAYSLIP_KIND_LABELS[input.kind]}は作れません。`,
    }
  }

  const target = { year: input.year, month: input.month }
  const previous = await findPreviousPayslip(context.organizationId, input.memberId, input.kind, target)
  if (previous === null) {
    return { ok: false, message: '写せる前回の明細がありません。1 人ずつ「明細を作る」から作ってください。' }
  }

  const notes: string[] = []
  let items = carryOverItems(input.kind, previous.items)
  if (items.length !== previous.items.length) notes.push('前回の年末調整の行は写していません')

  const payDate =
    input.payDate ?? shiftPayDate(previous.payslip.payDate, { year: previous.payslip.year, month: previous.payslip.month }, target)

  if (input.recalculate) {
    const base = calculationBaseOf(input.kind, items)
    const workDays = input.kind === 'salary' ? (previous.payslip.attendance.work_days ?? null) : null
    const result = calculatePayroll(
      { kind: input.kind, gross: base.gross, commute: base.commute, payDate, year: input.year, month: input.month, workDays },
      profile,
      payrollCompanyOf(context.settings),
    )
    if (!result.ok) {
      return { ok: false, message: `控除を計算できませんでした: ${result.message}` }
    }
    const replaced = replaceAutoDeductions(items, result.deductions, input.kind)
    items = replaced.items
    if (replaced.overlaps.length > 0) {
      notes.push(`「${replaced.overlaps.join('」「')}」は自動の行ではないため残しました。計算した行と二重になっていないか確かめてください`)
    }
    notes.push(...result.warnings)
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
    if (rulesReviewState(today) === 'overdue') {
      notes.unshift(`料率・税額表の確認期限（${formatPlainDate(RULES_REVIEW_BY)}）を過ぎています。公表されている料率と照らし合わせてください`)
    }
  }

  const checked = checkPayslipItems(items, { rate: previous.payslip.consumptionTaxRate, mode: context.settings.tax_round })
  if (checked.issues.length > 0) {
    return { ok: false, message: `前回の明細の行に直すところがあります: ${checked.issues[0]!.message}` }
  }

  const saved = await savePayslip({
    payslipId: null,
    memberId: input.memberId,
    kind: input.kind,
    year: input.year,
    month: input.month,
    payDate,
    note: null,
    items: checked.items,
    // 勤怠は前回を写す（1 人ずつ作るときに前回の内容を入れるのと同じ）。月で違えば開いて直す
    attendance: input.kind === 'salary' ? previous.payslip.attendance : {},
    consumptionTaxRate: input.kind === 'contract' ? previous.payslip.consumptionTaxRate : null,
  })
  if (!saved.ok) {
    return {
      ok: false,
      message:
        saved.reason === 'duplicate_month'
          ? 'この月の明細は既にあります（ほかの画面で作られた可能性があります）。'
          : describePayslipReason(saved.reason ?? '', saved.line_no !== undefined ? { lineNo: saved.line_no } : {}),
    }
  }

  const payslipId = String(saved['payslip_id'])
  await recordAudit(context, {
    action: 'payslip.created',
    targetType: 'payslip',
    targetId: payslipId,
    after: {
      memberId: input.memberId,
      kind: input.kind,
      year: input.year,
      month: input.month,
      netTotal: saved['net_total'],
      bulk: true,
      copiedFrom: previous.payslip.id,
      recalculated: input.recalculate,
    },
  })
  revalidatePath('/payslips')

  return { ok: true, payslipId, netTotal: Number(saved['net_total'] ?? 0), payDate, notes }
}
