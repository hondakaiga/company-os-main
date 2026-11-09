'use server'

/**
 * 年末調整の Server Action（管理者だけ。2026-10-26・ADR 0026）。
 *
 *   申告内容を保存 → saveYearEndAction（何度でも。確定したものは先に確定を取り消す）
 *   確定           → finalizeYearEndAction（サーバーで計算し直した結果を残す）
 *   確定の取り消し → reopenYearEndAction
 *   明細に入れる   → applyYearEndAction（過不足を、その月に払う給与明細書の作りかけに「年末調整還付／徴収」の行として入れる）
 *   本人の申告     → importSubmissionAction（取り込む）・returnSubmissionAction（差し戻す）（041）
 *   源泉徴収票     → deliverWithholdingSlipAction（本人の画面に交付する。電子交付の同意がある人だけ。041）
 *
 * 計算はいつもサーバーで、保存してある申告内容と明細から行う（画面から金額を受け取らない）。
 */

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { listMembers } from '@/modules/members/repository'
import { canEditPayslip, checkPayslipItems } from '@/modules/payslips/domain/payslip'
import { getPayslip, listSentSlips, savePayslip } from '@/modules/payslips/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { integer, text } from '@/modules/shared/form-data'

import { storeDocument } from '@/modules/files/documents'
import { categoryOf } from '@/modules/payslips/domain/item-category'
import { declarationSchema, yearEndLineOf } from './domain/year-end'
import { prepareWithholdingSlip } from './withholding-delivery'
import { renderWithholdingSlipPdf } from './withholding-slip-pdf'
import { loadMemberYearEnd } from './year-end'
import { finalizeYearEnd, getYearEnd, reopenYearEnd, saveYearEndDeclaration } from './year-end-repository'
import { getSubmission, insertDelivery, markSubmission } from './year-end-self-service'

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
  requireCapability(context, 'payroll.year_end')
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
    .filter((item) => categoryOf('salary', item) !== 'year_end')
    .map((item) => ({
      section: item.section,
      name: item.name,
      amount: item.amount,
      category: categoryOf('salary', item),
      ...(item.section === 'earning' ? { taxable: item.taxable } : {}),
    }))
  const line = yearEndLineOf(record.result.difference)
  const next =
    line === null
      ? kept
      : [
          ...kept,
          line.section === 'earning' ? line : { section: line.section, name: line.name, amount: line.amount, category: line.category },
        ]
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
  // 過不足があれば、入れた明細をそのまま開く（「明細を開いて確かめてください」で止めない）（2026-11-01）
  if (line !== null) redirect(`/payslips/${payslip.id}?saved=year-end`)
  return success(`過不足が無いため、${payslip.month}月分の給与明細書から年末調整の行を外しました。`)
}

// ---------------------------------------------------------------------------
// 本人からの申告（041・ADR 0027）
// ---------------------------------------------------------------------------

/**
 * 本人が画面から出した申告を、年末調整の申告内容に取り込む。
 * 過不足を入れる月・退職者の扱い・摘要は、会社が決めるものなので、管理者が入れていればそれを残す。
 * 取り込むと本人は直せなくなる（直してほしいときは「差し戻す」）。
 */
export async function importSubmissionAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  const submission = await getSubmission(context.organizationId, memberId, year)
  if (submission === null || submission.status !== 'submitted') return failure('取り込める申告がありません（本人がまだ出していないか、取り込み済みです）。')
  if (submission.broken) return failure('本人の申告を読めませんでした。差し戻して、本人に入れ直してもらってください。')

  const current = await getYearEnd(context.organizationId, memberId, year)
  if (current?.status === 'finalized') return failure('年末調整を確定済みです。取り込むときは、先に「確定を取り消す」を押してください。')

  const merged = {
    ...submission.declaration,
    applyMonth: current?.declaration.applyMonth ?? submission.declaration.applyMonth,
    retireeAdjust: current?.declaration.retireeAdjust ?? false,
    note: current?.declaration.note ?? '',
  }
  const saved = await saveYearEndDeclaration(context.organizationId, context.userId, memberId, year, merged)
  if (saved === 'finalized') return failure('年末調整を確定済みです。先に「確定を取り消す」を押してください。')

  // 管理者が自分の申告を取り込むときは、本人の申告の状態を変えられない（本人は自分で取り込めない決まり）
  const self = memberId === context.memberId
  if (!self) await markSubmission(context.organizationId, context.userId, submission.id, 'accepted')

  await recordAudit(context, {
    action: 'year_end.submission_imported',
    targetType: 'organization_member',
    targetId: memberId,
    after: { year },
  })
  revalidate(memberId)
  return success('本人の申告を取り込みました。下の申告内容と計算の結果を確かめてから「確定する」を押してください。')
}

/** 本人の申告を差し戻す（本人がもう一度直して出せるようにする）。取り込んだ内容は消さない */
export async function returnSubmissionAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  const submission = await getSubmission(context.organizationId, memberId, year)
  if (submission === null || submission.status === 'draft') return failure('差し戻す申告がありません。')
  if (memberId === context.memberId) return failure('自分の申告は差し戻せません。そのまま申告内容を直してください。')
  const done = await markSubmission(context.organizationId, context.userId, submission.id, 'draft')
  if (!done) return failure('差し戻せませんでした。画面を開き直してください。')

  await recordAudit(context, {
    action: 'year_end.submission_returned',
    targetType: 'organization_member',
    targetId: memberId,
    after: { year },
  })
  revalidate(memberId)
  return success('差し戻しました。本人の画面で直して出し直せるようになりました（直してほしいところは、本人に直接伝えてください）。')
}

/**
 * 源泉徴収票を本人の画面に交付する（電子交付）。
 * 本人が電子で受け取ることに同意している（申告の画面で同意した）ときだけ。同意が無ければ紙で渡す。
 * 作り直すと、本人の画面には新しい方だけが出る（前の分は記録として残る）。
 */
export async function deliverWithholdingSlipAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const target = await readTarget(formData)
  if (!target.ok) return target.result
  const { context, memberId, year } = target

  const submission = await getSubmission(context.organizationId, memberId, year)
  if (submission?.electronicConsentAt == null) {
    return failure('本人が電子で受け取ることに同意していません。PDF を印刷して紙で渡してください。')
  }

  const prepared = await prepareWithholdingSlip(context.organizationId, memberId, year)
  if (!prepared.ok) return failure(prepared.message)

  const pdf = await renderWithholdingSlipPdf(prepared.model)
  const safeName = prepared.name.replace(/[\\/:*?"<>|]/g, '_')
  const fileId = await storeDocument({
    organizationId: context.organizationId,
    uploadedBy: context.userId,
    folders: ['payroll', String(year), 'withholding-slips'],
    fileNames: [`${year}年分_源泉徴収票_${safeName}.pdf`, `${year}年分_源泉徴収票_${safeName}_${Date.now()}.pdf`],
    mimeType: 'application/pdf',
    bytes: pdf,
  })
  await insertDelivery({
    organizationId: context.organizationId,
    userId: context.userId,
    memberId,
    year,
    fileId,
    adjusted: prepared.adjusted,
  })

  await recordAudit(context, {
    action: 'payroll.withholding_slip_delivered',
    targetType: 'organization_member',
    targetId: memberId,
    after: { year, adjusted: prepared.adjusted },
  })
  revalidate(memberId)
  revalidatePath('/payslips')
  return success(
    `${prepared.name} さんの画面に ${year}年分の源泉徴収票を出しました${prepared.adjusted ? '' : '（年末調整をしていない形）'}。本人は「給与明細」の画面から開けます。`,
  )
}
