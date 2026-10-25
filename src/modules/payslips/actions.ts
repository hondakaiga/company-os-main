'use server'

/**
 * 給与明細 / 支払明細書の Server Action。
 *
 *   作成・修正 → savePayslipAction   （管理者。保存＝送信待ち。送信はされない）
 *   送信       → sendPayslipAction   （管理者。PDF を作って確定させ、本人へ送る）
 *   破棄       → discardPayslipAction（管理者）
 *
 * 【権限・状態の最終判定は DB 関数が行う】
 *   ここで先に確かめるのは、利用者に分かりやすいメッセージを返すためと、
 *   無駄な PDF 生成を避けるため。
 *
 * 【金額を 2 か所で計算しない】
 *   合計は DB（app.save_payslip）が行から計算する。
 *   ここでは行の検査だけを行い、合計は保存の結果を読んで表示する。
 */

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { recordAudit } from '@/modules/audit/record'
import { notifyLine } from '@/modules/line/notify'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { resolveMailConfig } from '@/modules/mail/resend'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { integer, list, requiredText, text } from '@/modules/shared/form-data'

import { getPayrollProfile } from '@/modules/payroll/repository'

import {
  ATTENDANCE_FIELDS,
  PAYSLIP_KIND_LABELS,
  PAYSLIP_SECTIONS,
  PAYSLIP_TITLES,
  checkPayslipItems,
  describePayslipReason,
  isPayslipKind,
  kindsFor,
  parseAttendanceInput,
  type AttendanceKey,
  type ConsumptionTaxRate,
  type PayslipItemInput,
  type PayslipSection,
} from './domain/payslip'
import { deliverPayslip } from './delivery'
import { loadOrganizationProfile, renderPdfForPayslip, storePayslipPdf } from './profile'
import {
  assignPayslipNumber,
  beginPayslipSend,
  discardPayslip,
  getPayslip,
  savePayslip,
  type PayslipRpcResult,
} from './repository'

const PAYSLIPS_PATH = '/payslips'
const YEN = new Intl.NumberFormat('ja-JP')

function reasonMessage(result: PayslipRpcResult): string {
  return describePayslipReason(result.reason ?? '', {
    ...(result.line_no !== undefined ? { lineNo: result.line_no } : {}),
  })
}

/**
 * フォームから明細の行を読む。
 *
 * 支給と控除で欄の名前を分けている（earning_name_0 / deduction_amount_3 のように）。
 * 1 つの並びにすると、画面で行を足したときにどちらの区分かが分からなくなる。
 */
function readItems(formData: FormData): PayslipItemInput[] {
  const items: PayslipItemInput[] = []

  for (const section of PAYSLIP_SECTIONS) {
    const names = formData.getAll(`${section}_name`)
    const amounts = formData.getAll(`${section}_amount`)
    // 支給の行の「税の対象か」（036）。行と同じ順に '1' / '0' が並ぶ
    const taxables = formData.getAll(`${section}_taxable`)

    names.forEach((value, index) => {
      if (typeof value !== 'string') return
      const raw = amounts[index]
      const digits = typeof raw === 'string' ? raw.replace(/[^0-9]/g, '') : ''
      const item: PayslipItemInput = {
        section: section as PayslipSection,
        name: value.trim(),
        amount: digits === '' ? 0 : Number(digits),
      }
      if (section === 'earning') item.taxable = taxables[index] !== '0'
      items.push(item)
    })
  }

  return items
}

export async function savePayslipAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')

  const memberId = requiredText(formData, 'member_id')
  if (memberId === '') return failure('対象のメンバーを選んでください。')

  const kind = requiredText(formData, 'kind')
  if (!isPayslipKind(kind)) return failure('支払の種類を選んでください。')

  const year = integer(formData, 'year')
  const month = integer(formData, 'month')
  if (year === null || month === null || month < 1 || month > 12) {
    return failure('対象の年月を正しく入れてください。')
  }

  // 雇用形態と賞与のオプションに合わない種類は作らない（036）
  const profile = await getPayrollProfile(context.organizationId, memberId)
  const allowed = kindsFor(profile.employmentType, context.settings.payroll_bonus_enabled)
  if (!allowed.includes(kind)) {
    return failure(
      kind === 'bonus' && !context.settings.payroll_bonus_enabled
        ? '賞与の明細は、会社設定 →「給与」のタブで「賞与の明細を使う」をオンにすると作れます。'
        : `この方は「${profile.employmentType === 'contractor' ? '業務委託' : '雇用'}」で登録されているため、「${PAYSLIP_KIND_LABELS[kind]}」の明細は作れません。人ごとの給与設定を確かめてください。`,
    )
  }

  // 勤怠は給与明細書だけ
  const attendanceRaw: Partial<Record<AttendanceKey, string>> = {}
  if (kind === 'salary') {
    for (const field of ATTENDANCE_FIELDS) attendanceRaw[field.key] = text(formData, `attendance_${field.key}`) ?? ''
  }
  const attendance = parseAttendanceInput(attendanceRaw)
  if (!attendance.ok) return failure(attendance.message)

  // 消費税率は業務委託だけ
  const rateRaw = text(formData, 'consumption_tax_rate')
  const consumptionTaxRate: ConsumptionTaxRate | null =
    kind === 'contract' && (rateRaw === '10' || rateRaw === '8') ? (Number(rateRaw) as ConsumptionTaxRate) : null

  const checked = checkPayslipItems(readItems(formData), {
    rate: consumptionTaxRate,
    mode: context.settings.tax_round,
  })
  if (checked.issues.length > 0) {
    const fieldErrors: Record<string, string> = {}
    for (const issue of checked.issues) {
      fieldErrors[`item_${issue.lineNo}`] =
        issue.lineNo === 0 ? issue.message : `${issue.lineNo} 行目: ${issue.message}`
    }
    return failure('入力を確認してください。', fieldErrors)
  }

  const payslipId = text(formData, 'payslip_id')

  const result = await savePayslip({
    payslipId,
    memberId,
    kind,
    year,
    month,
    payDate: text(formData, 'pay_date'),
    note: text(formData, 'note'),
    items: checked.items,
    attendance: attendance.value,
    consumptionTaxRate,
  })

  if (!result.ok) return failure(reasonMessage(result))

  const savedId = String(result['payslip_id'])
  const created = result['created'] === true

  await recordAudit(context, {
    action: created ? 'payslip.created' : 'payslip.updated',
    targetType: 'payslip',
    targetId: savedId,
    after: {
      slipNumber: result['slip_number'],
      memberId,
      kind,
      year,
      month,
      netTotal: result['net_total'],
    },
  })

  revalidatePath(PAYSLIPS_PATH)
  revalidatePath(`${PAYSLIPS_PATH}/${savedId}`)

  redirect(`${PAYSLIPS_PATH}/${savedId}?saved=${created ? 'created' : 'updated'}`)
}

/**
 * 本人へ送る。
 *
 * 【PDF を先に確定させる】
 *   送る直前に作り、保存してから送信を始める。
 *   送信のたびに作り直すと、送った内容と残っている内容がずれる。
 */
export async function sendPayslipAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')

  const payslipId = requiredText(formData, 'payslip_id')
  const loaded = await getPayslip(context.organizationId, payslipId)
  if (loaded === null) return failure('明細が見つかりません。')

  const { items } = loaded
  let { payslip } = loaded

  const recipients = list(formData, 'recipients')
  if (recipients.length === 0) return failure('送信先のメールアドレスを入力してください。')

  const profile = await loadOrganizationProfile(context.organizationId)
  if (
    resolveMailConfig(profile.settings.mail_from_address, profile.settings.mail_from_name) === null
  ) {
    return failure(
      'メール送信が設定されていないため送信できません。会社設定 → メールで差出人アドレスを設定してください。',
    )
  }

  // 番号は送るときに付ける（034）。PDF に載るので、PDF を作る前に付ける
  const numbered = await assignPayslipNumber(payslipId)
  if (!numbered.ok) return failure(reasonMessage(numbered))
  payslip = { ...payslip, slipNumber: String(numbered['slip_number']) }

  let pdfFileId: string
  try {
    const { bytes } = await renderPdfForPayslip(payslip, items, profile)
    pdfFileId = await storePayslipPdf({
      payslip,
      pdf: bytes,
      uploadedBy: context.userId,
      organizationId: context.organizationId,
    })
  } catch (cause) {
    return failure(
      `PDF を作成できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
  }

  const begun = await beginPayslipSend({ payslipId, recipients, pdfFileId })
  if (!begun.ok) return failure(reasonMessage(begun))

  const outcome = await deliverPayslip(context.organizationId, payslipId)

  if (!outcome.ok) {
    await recordAudit(context, {
      action: 'payslip.send_failed',
      targetType: 'payslip',
      targetId: payslipId,
      after: { slipNumber: payslip.slipNumber, message: outcome.message },
    })
    revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)
    return failure(`送信できませんでした: ${outcome.message}`)
  }

  await recordAudit(context, {
    action: 'payslip.sent',
    targetType: 'payslip',
    targetId: payslipId,
    after: {
      slipNumber: payslip.slipNumber,
      recipients: outcome.recipients,
      netTotal: payslip.netTotal,
    },
  })

  // LINE へ知らせる（本人へ）。文面に金額は入れない
  await notifyLine({
    organizationId: context.organizationId,
    event: 'payslip_issued',
    memberId: payslip.memberId,
    context: {
      title: PAYSLIP_TITLES[payslip.kind],
      period: `${payslip.year}年${payslip.month}月分`,
      path: `${PAYSLIPS_PATH}/${payslipId}`,
    },
  })

  revalidatePath(PAYSLIPS_PATH)
  revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)

  return success(
    `${PAYSLIP_TITLES[payslip.kind]}（${payslip.slipNumber}・${YEN.format(payslip.netTotal)} 円）を ${outcome.recipients.join(', ')} へ送信しました。` +
      (outcome.safeMode
        ? '\n（セーフモードが有効なため、実際にはテスト用のアドレスにだけ届いています）'
        : ''),
  )
}

export async function discardPayslipAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')

  const payslipId = requiredText(formData, 'payslip_id')
  const loaded = await getPayslip(context.organizationId, payslipId)
  if (loaded === null) return failure('明細が見つかりません。')

  const reason = text(formData, 'reason')
  const result = await discardPayslip(payslipId, reason)
  if (!result.ok) return failure(reasonMessage(result))

  await recordAudit(context, {
    action: 'payslip.discarded',
    targetType: 'payslip',
    targetId: payslipId,
    after: { slipNumber: loaded.payslip.slipNumber, reason },
  })

  revalidatePath(PAYSLIPS_PATH)
  revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)

  // 番号の無い作りかけは、番号を使っていないので「削除」になる（一覧からも消える。034）
  if (loaded.payslip.slipNumber === null) redirect(`${PAYSLIPS_PATH}?deleted=1`)
  return success(
    `${loaded.payslip.slipNumber} を破棄しました。番号は欠番にならないよう、破棄済みとして残ります。`,
  )
}
