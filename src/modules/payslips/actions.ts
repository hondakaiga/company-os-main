'use server'

/**
 * 給与明細 / 支払明細書の Server Action。
 *
 *   作成・修正 → savePayslipAction   （管理者。保存＝送信待ち。送信はされない）
 *   送信       → sendPayslipAction   （管理者。PDF を作って確定させ、本人へ送る）
 *   破棄       → discardPayslipAction（管理者）
 *   訂正       → correctPayslipAction（管理者。送った給与・賞与の明細を写した訂正版を作る。038）
 *
 * 【権限・状態の最終判定は DB 関数が行う】
 *   ここで先に確かめるのは、利用者に分かりやすいメッセージを返すためと、
 *   無駄な PDF 生成を避けるため。
 *
 * 【金額を 2 か所で計算しない】
 *   合計は DB（app.save_payslip）が行から計算する。
 *   ここでは行の検査だけを行い、合計は保存の結果を読んで表示する。
 */

import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { recordAudit } from '@/modules/audit/record'
import { notifyLine } from '@/modules/line/notify'
import { requireCapability, requireMember, type AuthContext } from '@/modules/auth/context'
import { resolveMailConfig } from '@/modules/mail/resend'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { integer, list, requiredText, text } from '@/modules/shared/form-data'

import { getPayrollProfile } from '@/modules/payroll/repository'

import {
  ATTENDANCE_FIELDS,
  PAYSLIP_KIND_LABELS,
  PAYSLIP_SECTIONS,
  PAYSLIP_TITLES,
  canSendPayslip,
  checkPayslipItems,
  describePayslipReason,
  isPayslipKind,
  kindsFor,
  parseAttendanceInput,
  payslipLabel,
  type AttendanceKey,
  type ConsumptionTaxRate,
  type PayslipItemInput,
  type PayslipSection,
} from './domain/payslip'
import { isItemCategory } from './domain/item-category'
import { deliverPayslip } from './delivery'
import { loadCorrectionOf, loadOrganizationProfile, renderPdfForPayslip, storePayslipPdf } from './profile'
import {
  beginPayslipSend,
  discardPayslip,
  getPayslip,
  savePayslip,
  startPayslipCorrection,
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
    // 行の種類（041）。行と同じ順に並ぶ。合わない値は名前から推し量る（保存時の categoryOf）
    const categories = formData.getAll(`${section}_category`)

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
      const category = categories[index]
      if (isItemCategory(section as PayslipSection, category)) item.category = category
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
        : `この方は「${profile.employmentType === 'contractor' ? '業務委託' : '雇用'}」で登録されているため、「${PAYSLIP_KIND_LABELS[kind]}」の明細は作れません。個人の給与設定を確かめてください。`,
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
  const recipients = list(formData, 'recipients')
  if (recipients.length === 0) return failure('送信先のメールアドレスを入力してください。')

  const outcome = await sendOne(context, payslipId, recipients)
  return outcome.ok ? success(outcome.message) : failure(outcome.message)
}

/**
 * 月の一覧からまとめて送る（2026-10-27）。1 回の呼び出しで 1 枚だけ送る。
 * 画面が 1 枚ずつ順に呼び、進み具合を出す（1 回で全員分を送ると、途中で時間切れになったときに
 * どこまで送れたか分からなくなるため）。送信先は保存してある宛先（初めは本人のメールアドレス）。
 */
export async function sendPayslipFromListAction(
  payslipId: string,
): Promise<{ ok: true; message: string; safeMode: boolean } | { ok: false; message: string }> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')
  if (!context.settings.payslip_enabled) return { ok: false, message: '給与明細の機能が使えない設定です。' }

  const loaded = await getPayslip(context.organizationId, payslipId)
  if (loaded === null) return { ok: false, message: '明細が見つかりません。' }
  const { payslip } = loaded
  if (!canSendPayslip(payslip.status) || payslip.supersededBy !== null) {
    return { ok: false, message: 'この明細は送信できる状態ではありません（画面を読み込み直してください）。' }
  }
  if (payslip.recipients.length === 0) {
    return { ok: false, message: '送信先がありません。明細を開いて送信先を入れてから送ってください。' }
  }
  return sendOne(context, payslipId, payslip.recipients)
}

/** 1 枚送る（PDF を作って保存 → 送信を始める → 送る → 監査ログ・LINE） */
async function sendOne(
  context: AuthContext,
  payslipId: string,
  recipients: readonly string[],
): Promise<{ ok: true; message: string; safeMode: boolean } | { ok: false; message: string }> {
  const loaded = await getPayslip(context.organizationId, payslipId)
  if (loaded === null) return { ok: false, message: '明細が見つかりません。' }

  const { items, payslip } = loaded

  const profile = await loadOrganizationProfile(context.organizationId)
  if (
    resolveMailConfig(profile.settings.mail_from_address, profile.settings.mail_from_name) === null
  ) {
    return {
      ok: false,
      message: 'メール送信が設定されていないため送信できません。会社設定 → メールで差出人アドレスを設定してください。',
    }
  }

  // 明細には番号を付けない（037）。誰の・何月の・どの種類かで見分ける
  // 訂正版なら、元の明細を送った日を PDF とメールに載せる（038）
  const correctionOf = await loadCorrectionOf(context.organizationId, payslip)

  let pdfFileId: string
  try {
    const { bytes } = await renderPdfForPayslip(payslip, items, profile, correctionOf)
    pdfFileId = await storePayslipPdf({
      payslip,
      pdf: bytes,
      uploadedBy: context.userId,
      organizationId: context.organizationId,
    })
  } catch (cause) {
    return { ok: false, message: `PDF を作成できませんでした: ${cause instanceof Error ? cause.message : String(cause)}` }
  }

  const begun = await beginPayslipSend({ payslipId, recipients, pdfFileId })
  if (!begun.ok) return { ok: false, message: reasonMessage(begun) }

  const outcome = await deliverPayslip(context.organizationId, payslipId)

  if (!outcome.ok) {
    await recordAudit(context, {
      action: 'payslip.send_failed',
      targetType: 'payslip',
      targetId: payslipId,
      after: { kind: payslip.kind, year: payslip.year, month: payslip.month, message: outcome.message },
    })
    revalidatePath(PAYSLIPS_PATH)
    revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)
    return { ok: false, message: `送信できませんでした: ${outcome.message}` }
  }

  await recordAudit(context, {
    action: 'payslip.sent',
    targetType: 'payslip',
    targetId: payslipId,
    after: {
      kind: payslip.kind,
      year: payslip.year,
      month: payslip.month,
      recipients: outcome.recipients,
      netTotal: payslip.netTotal,
      correctsPayslipId: payslip.correctsPayslipId,
    },
  })

  // LINE へ知らせる（本人へ）。文面に金額は入れない
  // 送り終わるのを待たずに画面へ返す（通知は応答の後に送る。失敗しても例外は出ない）
  after(() =>
    notifyLine({
      organizationId: context.organizationId,
      event: 'payslip_issued',
      memberId: payslip.memberId,
      context: {
        title: correctionOf !== null ? `${PAYSLIP_TITLES[payslip.kind]}（訂正）` : PAYSLIP_TITLES[payslip.kind],
        period: `${payslip.year}年${payslip.month}月分`,
        path: `${PAYSLIPS_PATH}/${payslipId}`,
      },
    }),
  )

  revalidatePath(PAYSLIPS_PATH)
  revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)
  if (payslip.correctsPayslipId !== null) revalidatePath(`${PAYSLIPS_PATH}/${payslip.correctsPayslipId}`)

  return {
    ok: true,
    safeMode: outcome.safeMode,
    message:
      `${payslipLabel({ kind: payslip.kind, year: payslip.year, month: payslip.month })}${correctionOf !== null ? 'の訂正版' : ''}（${YEN.format(payslip.netTotal)} 円）を ${outcome.recipients.join(', ')} へ送信しました。` +
      (outcome.safeMode ? '\n（セーフモードが有効なため、実際にはテスト用のアドレスにだけ届いています）' : ''),
  }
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
    after: { kind: loaded.payslip.kind, year: loaded.payslip.year, month: loaded.payslip.month, reason },
  })

  revalidatePath(PAYSLIPS_PATH)
  revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)

  // 作りかけの訂正版を削除したら、元の明細へ戻る（訂正をやめた。038）
  const original = loaded.payslip.correctsPayslipId
  if (original !== null) {
    revalidatePath(`${PAYSLIPS_PATH}/${original}`)
    if (loaded.payslip.sentAt === null) redirect(`${PAYSLIPS_PATH}/${original}?correction=cancelled`)
  }

  // 一度も送っていない作りかけは「削除」になる（一覧からも消える。037）
  if (loaded.payslip.sentAt === null) redirect(`${PAYSLIPS_PATH}?deleted=1`)
  return success(
    `${payslipLabel({ kind: loaded.payslip.kind, year: loaded.payslip.year, month: loaded.payslip.month })}を破棄しました。送ったものなので、破棄済みとして残ります。`,
  )
}

/**
 * 送った給与明細書・賞与明細書を直して送り直す（038・ADR 0022）。
 *
 * 【送ったものは書き換えない】
 *   元の明細を写した「訂正版」（送信待ち）を作り、その編集画面へ移る。
 *   訂正版を送るまで、本人には元の明細が見えたまま。送ると元の明細は「訂正前」になる。
 *   支払明細書（業務委託）は仕入明細書を兼ねるので、これまでどおり破棄して作り直す。
 */
export async function correctPayslipAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'payslip.manage')

  const payslipId = requiredText(formData, 'payslip_id')
  const loaded = await getPayslip(context.organizationId, payslipId)
  if (loaded === null) return failure('明細が見つかりません。')

  const result = await startPayslipCorrection(payslipId)
  if (!result.ok) {
    // すでに訂正版があるときは、その訂正版を開く
    if (result.reason === 'already_corrected' && typeof result['payslip_id'] === 'string') {
      redirect(`${PAYSLIPS_PATH}/${result['payslip_id']}`)
    }
    return failure(reasonMessage(result))
  }

  const correctionId = String(result['payslip_id'])

  await recordAudit(context, {
    action: 'payslip.correction_started',
    targetType: 'payslip',
    targetId: correctionId,
    after: {
      originalId: payslipId,
      kind: loaded.payslip.kind,
      year: loaded.payslip.year,
      month: loaded.payslip.month,
    },
  })

  revalidatePath(PAYSLIPS_PATH)
  revalidatePath(`${PAYSLIPS_PATH}/${payslipId}`)

  redirect(`${PAYSLIPS_PATH}/${correctionId}/edit`)
}
