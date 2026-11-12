'use server'

/**
 * 経費の申請（Server Action）。
 *
 * 【領収書を先に預かる理由】
 *   フォームの検証で弾かれるたびに、撮影した画像を選び直すのは苦痛。
 *   領収書は独立したアクションで先に保存し、フォームは file_id だけを持つ。
 *   ステップ 7 の AI 読取も、この「先に預かった画像」に対して行う。
 */

import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { recordAudit } from '@/modules/audit/record'
import { notifyLine } from '@/modules/line/notify'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  checkInputPeriod,
  describeInputPeriod,
  DEFAULT_PAPER_SIZE,
  isPaperSizeKey,
} from '@/modules/files/domain/image-requirements'
import { extractReceipt, resolveExtractionConfig } from '@/modules/ai/receipt-extract'
import { describeReview } from '@/modules/ai/domain/extraction'
import { attachAcceptedValues, recordAiReview } from '@/modules/ai/repository'
import { uploadFile } from '@/modules/files/upload'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { integer, requiredText, text } from '@/modules/shared/form-data'

import {
  isPaymentMethod,
  isTaxRateType,
  validateExpense,
  type ExpenseInput,
  type ExpenseWarning,
} from './domain/expense'
import { checkTransportRows, transportTotal, type TransportRow } from './domain/transport'
import { listCategories } from './categories/repository'
import {
  attachReceipts,
  getExpense,
  insertExpense,
  saveTransportExpenses,
  updateExpense,
} from './repository'
import { type ReceiptDraft, type UploadReceiptResult } from './upload-result'

const EXPENSES_PATH = '/expenses'
const TRANSPORT_PATH = '/expenses/transport'

// ---------------------------------------------------------------------------
// 領収書のアップロード
// ---------------------------------------------------------------------------

export async function uploadReceipt(
  _previous: UploadReceiptResult,
  formData: FormData,
): Promise<UploadReceiptResult> {
  const context = await requireMember()
  requireCapability(context, 'expense.create')

  const file = formData.get('receipt')
  if (!(file instanceof File) || file.size === 0) {
    return { status: 'error', message: 'ファイルを選択してください。' }
  }

  const paperSizeValue = formData.get('paper_size')
  const paperSize = isPaperSizeKey(paperSizeValue) ? paperSizeValue : DEFAULT_PAPER_SIZE

  // バイト列は一度だけ読み、保存と AI 読取の両方で使う
  const bytes = new Uint8Array(await file.arrayBuffer())

  const result = await uploadFile({
    context,
    bytes,
    fileName: file.name,
    folders: ['receipts'],
    paperSize,
    // 紙の領収書を撮影したものとして扱い、スキャナ保存の要件を適用する。
    // PDF は uploadFile 側で画像検査の対象外になる。
    enforceScannerRequirements: true,
  })

  if (!result.ok) {
    return {
      status: 'error',
      message: result.message,
      ...(result.violations ? { violations: result.violations } : {}),
    }
  }

  const uploaded = {
    fileId: result.file.fileId,
    thumbnailFileId: result.file.thumbnailFileId,
    fileName: file.name,
    widthPx: result.file.widthPx,
    heightPx: result.file.heightPx,
    effectiveDpi: result.file.effectiveDpi,
  }

  const draft = await runExtraction(context, bytes, result.file.mimeType)

  return {
    status: 'success',
    message: `${file.name} を受け付けました。`,
    file: uploaded,
    ...(draft ? { draft } : {}),
  }
}

/**
 * AI 読取を実行して下書きを作る。
 *
 * 【失敗しても null を返す】
 *   AI は補助機能。読み取れなくても手入力で申請できなければならない（要件 9-1）。
 *   AI が未設定の会社でも、経費申請は通常どおり動く。
 */
async function runExtraction(
  context: Awaited<ReturnType<typeof requireMember>>,
  bytes: Uint8Array,
  mimeType: string,
): Promise<ReceiptDraft | undefined> {
  // PDF は画像として読み取らない
  if (!mimeType.startsWith('image/')) return undefined

  const config = resolveExtractionConfig()
  if (config === null) return undefined

  const result = await extractReceipt(bytes, config)

  if (result === null) return undefined

  const reviewId = await recordAiReview({
    organizationId: context.organizationId,
    targetType: 'expense',
    targetId: null,
    provider: result.provider,
    model: result.model,
    rawResponse: result.raw,
    extracted: { ...result.extraction },
    confidence: result.extraction.confidence,
  })

  return {
    usedOn: result.extraction.usedOn,
    amount: result.extraction.amount,
    confidence: result.extraction.confidence,
    reviewMessages: describeReview(result.flags, result.extraction),
    reviewId,
  }
}

// ---------------------------------------------------------------------------
// 申請
// ---------------------------------------------------------------------------

function readExpenseForm(formData: FormData): ExpenseInput {
  const payerKind = requiredText(formData, 'payer_kind')
  const isOther = payerKind === 'other'

  const taxRateType = requiredText(formData, 'tax_rate_type')
  const paymentMethod = requiredText(formData, 'payment_method')

  return {
    payerMemberId: isOther ? null : text(formData, 'payer_member_id'),
    payerNameOther: isOther ? text(formData, 'payer_name_other') : null,
    usedOn: text(formData, 'used_on'),
    categoryId: text(formData, 'category_id'),
    amount: integer(formData, 'amount'),
    taxRateType: isTaxRateType(taxRateType) ? taxRateType : null,
    paymentMethod: isPaymentMethod(paymentMethod) ? paymentMethod : null,
    description: requiredText(formData, 'description'),
    partnerId: text(formData, 'partner_id'),
    partnerNameRaw: text(formData, 'partner_name_raw'),
    hasReceipt: requiredText(formData, 'has_receipt') === 'yes',
    note: text(formData, 'note'),
    receiptFileIds: formData.getAll('receipt_file_id').filter((v): v is string => typeof v === 'string'),
  }
}

function warningsToMessage(warnings: readonly ExpenseWarning[]): string {
  if (warnings.length === 0) return ''
  return `\n要確認: ${warnings.map((warning) => warning.message).join(' ')}`
}

/** 今日の日付を 'YYYY-MM-DD'（JST）で返す。 */
function todayInJst(): string {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' })
  return formatter.format(new Date())
}

/**
 * 経費を保存する（新規・修正の両方）。
 *
 * @param existingId 修正するときは対象の経費 ID。下書きと差戻しの、本人の分だけ直せる
 *                   （RLS の expenses_update と同じ線。画面でも先に確かめて分かる文言を返す）
 */
async function saveExpense(formData: FormData, submit: boolean, existingId: string | null = null): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'expense.create')

  const input = readExpenseForm(formData)

  const existing = existingId === null ? null : await getExpense(context.organizationId, existingId)
  if (existingId !== null) {
    if (existing === null) return failure('対象の経費が見つかりません。')
    if (existing.status !== 'draft' && existing.status !== 'returned') {
      return failure('この経費はもう直せません（申請中・承認済み・精算済み・却下のいずれかです）。')
    }
    if (existing.payerMemberId !== context.memberId) {
      return failure('自分が立て替えた経費だけ直せます。')
    }
    if (existing.isTransport) {
      return failure('交通費の画面から入れた経費は、交通費の画面で直してください。')
    }
  }

  const categories = await listCategories(context.organizationId)

  // 会社設定で「勘定科目として扱う」を on にしている会社だけ、分類を必須にする。
  // off の会社では画面に「用途」という任意の項目として出しており、
  // 未選択のまま申請できる。その場合は「わからない」に寄せて記録する。
  const categoryRequired = context.settings.expense_category_enabled
  const fallback = categoryRequired
    ? undefined
    : categories.find((item) => item.isUnknown && item.isActive)
  const category = categories.find((item) => item.id === input.categoryId) ?? fallback

  const validation = validateExpense(input, {
    categoryIsUnknown: category?.isUnknown ?? false,
    categoryRequired,
  })

  if (!validation.ok) {
    const fieldErrors: Record<string, string> = {}
    for (const error of validation.errors) {
      if (!(error.field in fieldErrors)) fieldErrors[error.field] = error.message
    }
    return failure('入力内容を確認してください。', fieldErrors)
  }

  if (category === undefined || !category.isActive) {
    return failure('選択した勘定科目が使えません。一覧から選び直してください。', {
      categoryId: '有効な勘定科目を選択してください。',
    })
  }

  const today = todayInJst()

  // 使用日が空欄なら申請日を使う（要件 5-3）
  const usedOn = input.usedOn ?? today

  const fields = {
    payerMemberId: input.payerMemberId,
    payerNameOther: input.payerNameOther,
    usedOn,
    categoryId: category.id,
    // validateExpense を通過しているため null ではない
    amount: input.amount!,
    taxRateType: input.taxRateType!,
    paymentMethod: input.paymentMethod!,
    description: input.description.trim(),
    // 取引先の選択欄は、取引先を見られる人にだけ出る（048）。欄が無いときは、保存済みの取引先を消さない
    partnerId: formData.has('partner_id') ? input.partnerId : (existing?.partnerId ?? null),
    partnerNameRaw: input.partnerNameRaw,
    hasReceipt: input.hasReceipt,
    note: input.note,
  } as const

  // 修正で「保存だけ」のときは、差戻しの状態を保つ（勝手に下書きへ戻さない）
  const status = submit ? 'submitted' : (existing?.status ?? 'draft')
  const submittedAt = submit ? new Date().toISOString() : (existing?.submittedAt ?? null)

  let expenseId: string
  if (existing !== null) {
    expenseId = existing.id
    await updateExpense(context.organizationId, expenseId, context.userId, { ...fields, status, submittedAt })
    await recordAudit(context, {
      action: 'expense.updated',
      targetType: 'expense',
      targetId: expenseId,
      before: { amount: existing.amount, usedOn: existing.usedOn, categoryId: existing.categoryId, paymentMethod: existing.paymentMethod, status: existing.status },
      after: { amount: fields.amount, usedOn, categoryId: category.id, paymentMethod: fields.paymentMethod, status },
    })
  } else {
    expenseId = await insertExpense({
      organizationId: context.organizationId,
      createdBy: context.userId,
      ...fields,
      status,
      submittedAt,
    })
  }

  await attachReceipts(
    context.organizationId,
    context.userId,
    expenseId,
    input.receiptFileIds.map((fileId) => ({ fileId, thumbnailFileId: null })),
  )

  // AI が出した値と、人間が確定した値の両方を残す。
  // この差分が誤読率になり、閾値の調整根拠になる（設計提案書 8-1 リスク 7）。
  const aiReviewId = text(formData, 'ai_review_id')
  if (aiReviewId !== null) {
    await attachAcceptedValues(aiReviewId, context.organizationId, expenseId, {
      usedOn,
      amount: input.amount,
      taxRateType: input.taxRateType,
      categoryId: category.id,
      merchant: input.partnerNameRaw,
    })
  }

  // 入力期間の超過を警告に加える（電子帳簿保存法・スキャナ保存）
  const [year, month, day] = today.split('-').map(Number)
  const [usedYear, usedMonth, usedDay] = usedOn.split('-').map(Number)

  const period = checkInputPeriod(
    { year: usedYear!, month: usedMonth!, day: usedDay! },
    { year: year!, month: month!, day: day! },
    context.settings.receipt_input_limit_days,
  )

  const periodWarning = describeInputPeriod(period)

  if (submit) {
    await recordAudit(context, {
      action: 'expense.submitted',
      targetType: 'expense',
      targetId: expenseId,
      after: {
        amount: input.amount,
        categoryId: category.id,
        paymentMethod: input.paymentMethod,
        usedOn,
      },
    })

    // LINE へ知らせる（承認者へ）。以前は再申請のときだけ送っていて、
    // 新しく申請したときに承認者へ届いていなかった（呼び出しの配線漏れ）
    // 送り終わるのを待たずに画面へ返す（通知は応答の後に送る。失敗しても例外は出ない）
    after(() =>
      notifyLine({
        organizationId: context.organizationId,
        event: 'expense_submitted',
        context: {
          actorName: context.displayName ?? '申請者',
          amount: input.amount!,
          path: '/approvals',
        },
      }),
    )
  }

  revalidatePath(EXPENSES_PATH)
  revalidatePath(`${EXPENSES_PATH}/${expenseId}`)

  // 修正のときは詳細画面へ戻す。新規はフォームに結果を出す（続けて申請できるように）
  if (existing !== null) redirect(`${EXPENSES_PATH}/${expenseId}?saved=${submit ? 'submitted' : 'updated'}`)

  const base = submit
    ? `経費を申請しました（${input.amount!.toLocaleString()} 円）。承認をお待ちください。`
    : '下書きとして保存しました。'

  return success(base + warningsToMessage(validation.warnings) + (periodWarning ? `\n${periodWarning}` : ''))
}

export async function submitExpense(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return saveExpense(formData, true)
}

export async function saveExpenseDraft(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return saveExpense(formData, false)
}

/** 下書き・差戻しの経費を直して、申請する。 */
export async function resubmitEditedExpense(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return saveExpense(formData, true, requiredText(formData, 'expense_id'))
}

/** 下書き・差戻しの経費を直して、保存だけする（申請はしない）。 */
export async function saveEditedExpense(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return saveExpense(formData, false, requiredText(formData, 'expense_id'))
}

/**
 * 下書き・差戻しの経費を申請する。
 *
 * 内容はそのままで、ステータス遷移だけを扱う（内容を直すのは saveEditedExpense）。
 */
export async function submitExistingExpense(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'expense.create')

  const expenseId = requiredText(formData, 'expense_id')
  const expense = await getExpense(context.organizationId, expenseId)

  if (expense === null) return failure('対象の経費が見つかりません。')

  if (expense.status !== 'draft' && expense.status !== 'returned') {
    return failure('この経費は申請できる状態ではありません。')
  }

  await updateExpense(context.organizationId, expenseId, context.userId, {
    status: 'submitted',
    submittedAt: new Date().toISOString(),
  })

  await recordAudit(context, {
    action: 'expense.submitted',
    targetType: 'expense',
    targetId: expenseId,
    before: { status: expense.status },
    after: { status: 'submitted' },
  })

  // LINE へ知らせる（承認者へ）
  // 送り終わるのを待たずに画面へ返す（通知は応答の後に送る。失敗しても例外は出ない）
  after(() =>
    notifyLine({
      organizationId: context.organizationId,
      event: 'expense_submitted',
      context: {
        actorName: context.displayName ?? '申請者',
        amount: expense.amount,
        path: '/approvals',
      },
    }),
  )

  revalidatePath(EXPENSES_PATH)
  revalidatePath(`${EXPENSES_PATH}/${expenseId}`)

  // 申請すると「申請」の欄ごと消えるため、結果は詳細画面の上に出す（2026-11-01）
  redirect(`${EXPENSES_PATH}/${expenseId}?saved=sent`)
}

// =============================================================================
// 交通費（024）
//
// 【1 か月ぶんをまとめて受け取る】
//   出勤日ごとに 1 行なので、1 か月で 20 行前後になる。
//   1 行ずつ保存すると画面を 1 回押すのに 20 往復するため、まとめて 1 回で送る。
//
// 【誤りは行ごとに返す】
//   どの日のどの欄が悪いのかを示す。全部まとめて「保存できません」とだけ返すと、
//   20 行のどこが悪いのか画面から分からない。
// =============================================================================

export async function saveTransportAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'expense.create')

  const memberId = requiredText(formData, 'member_id')
  if (memberId === '') return failure('立替える人が指定されていません。')

  // 他人の立替を入れられるのは「ほかの人の経費・交通費を代わりに入れる」人だけ（expense.proxy。047）。DB 側でも同じ判定をする
  if (memberId !== context.memberId && !can(context.access, 'expense.proxy')) {
    return failure('ほかの人の交通費を入力する権限がありません。')
  }

  const dates = formData
    .getAll('row_date')
    .filter((value): value is string => typeof value === 'string')

  const rows: TransportRow[] = dates.map((date) => ({
    usedOn: date,
    amount: integer(formData, `amount_${date}`) ?? 0,
    siteId: text(formData, `site_${date}`),
    destination: text(formData, `destination_${date}`),
    route: text(formData, `route_${date}`),
    roundTrip: formData.get(`round_trip_${date}`) === 'on',
    note: text(formData, `note_${date}`),
  }))

  const checked = checkTransportRows(rows)

  if (checked.issues.length > 0) {
    const fieldErrors: Record<string, string> = {}
    for (const issue of checked.issues) {
      fieldErrors[`${issue.field}_${issue.usedOn}`] = `${issue.usedOn}: ${issue.message}`
    }
    return failure('入力を確認してください。', fieldErrors)
  }

  const submit = formData.get('intent') === 'submit'

  const result = await saveTransportExpenses({
    memberId,
    rows: [...checked.rows, ...checked.clearing].map((row) => ({
      used_on: row.usedOn,
      amount: row.amount,
      site_id: row.siteId,
      // 「内容」には区間を使わない（現場名か行き先。どちらも無ければ「交通費」）。2026-10-13 利用者の指示
      destination: row.siteId === null && (row.destination ?? '') === '' ? '交通費' : row.destination,
      route: row.route,
      round_trip: row.roundTrip,
      note: (row.note ?? '').trim() === '' ? null : (row.note ?? '').trim(),
    })),
    submit,
  })

  if (!result.ok) {
    if (result.reason === 'transport_category_missing') {
      return failure(
        '交通費を入れる勘定科目が見つかりません。設定 →「経費の分類」で科目を確かめるか、' +
          '会社設定で交通費の科目コードを直してください。',
      )
    }
    if (result.reason === 'not_own_record') {
      return failure('ほかの人の交通費を入力する権限がありません。')
    }
    if (result.reason === 'note_too_long') {
      return failure('備考は 200 文字までにしてください。')
    }
    if (result.reason === 'site_not_found') {
      return failure('選んだ現場が見つかりません。画面を再読み込みしてください。')
    }
    return failure('交通費を保存できませんでした。画面を再読み込みしてやり直してください。')
  }

  const saved = typeof result['saved'] === 'number' ? result['saved'] : 0
  const cleared = typeof result['cleared'] === 'number' ? result['cleared'] : 0
  const skipped = typeof result['skipped'] === 'number' ? result['skipped'] : 0

  await recordAudit(context, {
    action: submit ? 'expense.submitted' : 'expense.transport_saved',
    targetType: 'expense',
    targetId: memberId,
    after: { payer_member_id: memberId, saved, cleared, skipped, total: transportTotal(checked.rows) },
  })

  revalidatePath(TRANSPORT_PATH)
  revalidatePath(EXPENSES_PATH)

  const parts: string[] = []
  parts.push(
    submit
      ? `${saved} 日ぶんの交通費を申請しました（合計 ${transportTotal(checked.rows).toLocaleString('ja-JP')} 円）。`
      : `${saved} 日ぶんの交通費を下書きとして保存しました（合計 ${transportTotal(checked.rows).toLocaleString('ja-JP')} 円）。`,
  )
  if (cleared > 0) parts.push(`${cleared} 日ぶんを取り消しました。`)
  if (skipped > 0) {
    parts.push(
      `${skipped} 日ぶんは申請済みのため変更していません。直す場合は経費の画面から差し戻してください。`,
    )
  }
  for (const warning of checked.warnings) parts.push(`${warning.usedOn}: ${warning.message}`)

  return success(parts.join('\n'))
}
