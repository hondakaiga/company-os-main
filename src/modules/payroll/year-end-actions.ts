'use server'

/**
 * 年末調整の Server Action（管理者だけ。2026-10-26・ADR 0026）。
 *
 *   申告内容を保存 → saveYearEndAction（何度でも。確定したものは先に確定を取り消す）
 *   確定           → finalizeYearEndAction（サーバーで計算し直した結果を残す）
 *   確定の取り消し → reopenYearEndAction
 *   明細に入れる   → applyYearEndAction（過不足を、その月に払う給与明細書の作りかけに「年末調整還付／徴収」の行として入れる）
 *
 * 計算はいつもサーバーで、保存してある申告内容と明細から行う（画面から金額を受け取らない）。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import { canEditPayslip, checkPayslipItems } from '@/modules/payslips/domain/payslip'
import { getPayslip, listSentSlips, savePayslip } from '@/modules/payslips/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { integer, text } from '@/modules/shared/form-data'

import { YEAR_END_COLLECT_NAME, YEAR_END_REFUND_NAME } from './domain/ledger'
import { declarationSchema, yearEndLineOf } from './domain/year-end'
import { loadMemberYearEnd } from './year-end'
import { finalizeYearEnd, getYearEnd, reopenYearEnd, saveYearEndDeclaration } from './year-end-repository'

const YEN = new Intl.NumberFormat('ja-JP')

/** zod の欄の位置を、画面の言葉にする */
const FIELD_LABELS: Record<string, string> = {
  previousJobs: '前の勤務先',
  spouse: '配偶者',
  relatives: '扶養親族',
  name: '氏名',
  birthDate: '生年月日',
  income: '所得の見積額',
  payer: '支払者の名前',
  paid: '支払金額',
}

function describeIssue(path: PropertyKey[]): string {
  const unit = path[0] === 'previousJobs' ? '社目' : '人目'
  const parts = path.map((part) =>
    typeof part === 'number' ? `${part + 1} ${unit}` : (FIELD_LABELS[String(part)] ?? String(part)),
  )
  return parts.join(' の ')
}

async function readTarget(formData: FormData): Promise<
  | { ok: true; context: Awaited<ReturnType<typeof requireMember>>; memberId: string; year: number }
  | { ok: false; result: ActionResult }
> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')
  const memberId = text(formData, 'member_id')
  const year = integer(formData, 'year')
  const members = await listMembers(context.organizationId)
  if (memberId === null || !members.some((member) => member.id === memberId)) {
    return { ok: false, result: failure('メンバーが見つかりません。') }
  }
  if (year === null || year < 2020 || year > 2100) return { ok: false, result: failure('年を正しく選んでください。') }
  return { ok: true, context, memberId, year }
}

function revalidate(memberId: string): void {
  revalidatePath('/payslips/year-end')
  revalidatePath(`/payslips/year-end/${memberId}`)
}

export async function saveYearEndAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  let raw: unknown
  try {
    raw = JSON.parse(text(formData, 'declaration') ?? '{}')
  } catch {
    return failure('申告内容を読めませんでした。画面を開き直してください。')
  }
  const parsed = declarationSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    return failure(`「${describeIssue(issue.path)}」を確かめてください（空の欄や、日付・金額の形）。`)
  }

  const saved = await saveYearEndDeclaration(context.organizationId, context.userId, memberId, year, parsed.data)
  if (saved === 'finalized') return failure('確定済みです。直すときは、先に「確定を取り消す」を押してください。')

  // 申告内容は個人の情報なので、監査ログには年と人だけを残す
  await recordAudit(context, {
    action: 'year_end.saved',
    targetType: 'organization_member',
    targetId: memberId,
    after: { year },
  })
  revalidate(memberId)
  return success('申告内容を保存しました。下の計算の結果を確かめてから「確定する」を押してください。')
}

export async function finalizeYearEndAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  const loaded = await loadMemberYearEnd(context.organizationId, memberId, year)
  if (loaded.record === null) return failure('先に申告内容を保存してください（申告書が無い人も、空のまま一度保存します）。')
  if (loaded.record.status === 'finalized') return failure('すでに確定しています。')
  if (loaded.record.broken) return failure('保存してある申告内容が読めません。入れ直して保存してください。')
  if (!loaded.outcome.ok) return failure(loaded.outcome.message)

  const done = await finalizeYearEnd(context.organizationId, context.userId, loaded.record.id, loaded.outcome.result)
  if (!done) return failure('確定できませんでした。画面を開き直してください。')

  await recordAudit(context, {
    action: 'year_end.finalized',
    targetType: 'organization_member',
    targetId: memberId,
    after: { year, difference: loaded.outcome.result.difference },
  })
  revalidate(memberId)
  const difference = loaded.outcome.result.difference
  return success(
    difference === 0
      ? '確定しました。過不足はありません。'
      : `確定しました。${difference < 0 ? `還付 ${YEN.format(-difference)} 円` : `徴収 ${YEN.format(difference)} 円`}を、${loaded.record.declaration.applyMonth} 月に払う給与明細書に入れてください（下のボタンで入れられます）。`,
  )
}

export async function reopenYearEndAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  const record = await getYearEnd(context.organizationId, memberId, year)
  if (record === null || record.status !== 'finalized') return failure('確定していません。')
  const done = await reopenYearEnd(context.organizationId, context.userId, record.id)
  if (!done) return failure('確定を取り消せませんでした。画面を開き直してください。')

  await recordAudit(context, {
    action: 'year_end.reopened',
    targetType: 'organization_member',
    targetId: memberId,
    after: { year },
  })
  revalidate(memberId)
  return success('確定を取り消しました。申告内容を直して、もう一度確定してください（明細に入れた年末調整の行は、確定し直した後に入れ直してください）。')
}

/**
 * 確定した過不足を、その月に支払日がある給与明細書（作りかけ）に入れる。
 * すでに入っている「年末調整還付」「年末調整徴収」の行は置き換える。送った明細は書き換えない。
 */
export async function applyYearEndAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  const record = await getYearEnd(context.organizationId, memberId, year)
  if (record === null || record.status !== 'finalized' || record.result === null) {
    return failure('先に年末調整を確定してください。')
  }
  const month = record.declaration.applyMonth
  const from = `${year}-${String(month).padStart(2, '0')}-01`
  const to = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`
  const candidates = (await listSentSlips(context.organizationId, { from, to, memberId, kinds: ['salary'], scope: 'current' })).filter(
    (slip) => slip.payDate !== null,
  )
  if (candidates.length === 0) {
    return failure(`${year}年${month}月に支払日がある給与明細書がありません。先に${month}月の給与明細書を作って保存してください。`)
  }
  const latest = candidates.sort((a, b) => (a.payDate! < b.payDate! ? 1 : -1))[0]!
  const found = await getPayslip(context.organizationId, latest.id)
  if (found === null) return failure('給与明細書が見つかりません。')
  const { payslip, items } = found
  if (!canEditPayslip(payslip.status)) {
    return failure(
      `${payslip.year}年${payslip.month}月分の給与明細書はもう送っているため、書き換えられません。訂正版を作ってから、もう一度押してください。`,
    )
  }

  const kept = items
    .filter((item) => item.name.trim() !== YEAR_END_REFUND_NAME && item.name.trim() !== YEAR_END_COLLECT_NAME)
    .map((item) => ({
      section: item.section,
      name: item.name,
      amount: item.amount,
      ...(item.section === 'earning' ? { taxable: item.taxable } : {}),
    }))
  const line = yearEndLineOf(record.result.difference)
  const next = line === null ? kept : [...kept, line.section === 'earning' ? line : { section: line.section, name: line.name, amount: line.amount }]
  const checked = checkPayslipItems(next, { rate: null, mode: context.settings.tax_round })
  if (checked.issues.length > 0) return failure(`給与明細書の行を確かめてください: ${checked.issues[0]!.message}`)

  const saved = await savePayslip({
    payslipId: payslip.id,
    memberId,
    kind: 'salary',
    year: payslip.year,
    month: payslip.month,
    payDate: payslip.payDate,
    note: payslip.note,
    items: checked.items,
    attendance: payslip.attendance,
    consumptionTaxRate: null,
  })
  if (!saved.ok) return failure(`給与明細書に入れられませんでした（${saved.reason ?? '理由不明'}）。`)

  await recordAudit(context, {
    action: 'payslip.updated',
    targetType: 'payslip',
    targetId: payslip.id,
    after: { memberId, kind: 'salary', year: payslip.year, month: payslip.month, yearEnd: record.result.difference },
  })
  revalidate(memberId)
  revalidatePath(`/payslips/${payslip.id}`)
  revalidatePath('/payslips')
  return success(
    line === null
      ? `過不足が無いため、${payslip.month}月分の給与明細書から年末調整の行を外しました。`
      : `${payslip.month}月分の給与明細書に「${line.name}」${YEN.format(line.amount)} 円を入れました。明細を開いて確かめてから送ってください。`,
  )
}
