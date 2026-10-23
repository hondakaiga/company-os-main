'use server'

/**
 * 実績の登録・編集・マスタ管理（Server Action）。
 *
 * 【書き込みは必ずここを通る】
 *   ブラウザから Supabase へ直接書き込む経路は作らない。
 *   認証 → 権限 → 検証 → DB → 監査ログ → 再描画 を 1 か所に集約することで、
 *   監査ログの記録漏れを構造的に防ぐ。
 *
 * 【検証を二重に書く理由】
 *   最終的な判定は DB の app.save_performance_day() が行う（SQL 直叩きでも抜けない）。
 *   ただし DB まで行って弾かれると、画面に出せるのは理由コードだけになる。
 *   どの行のどの項目が悪いのかを示すため、同じ規則を domain/validate.ts にも置く。
 */

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'

import { recordAudit } from '@/modules/audit/record'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  MAX_TRANSPORT_AMOUNT,
  pickCalendarTransport,
  type CalendarTransportCell,
} from '@/modules/expenses/domain/transport'
import { saveTransportExpenses } from '@/modules/expenses/repository'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { checkbox, integer, requiredText, text } from '@/modules/shared/form-data'

import { PERFORMANCE_ITEMS, performanceReasonMessage, ZERO_COUNTS } from './domain/performance'
import { WEEKDAYS, type Weekday } from './domain/submission'
import {
  MAX_ENTRIES_PER_DAY,
  toEntriesJson,
  toFieldErrors,
  validateDayInput,
  type EntryInput,
} from './domain/validate'
import {
  deletePerformanceDay,
  deletePerformanceMaster,
  findDayByMemberAndDate,
  getDay,
  insertCarrier,
  insertSite,
  listCarriers,
  listDays,
  listSites,
  savePerformanceDay,
  setSubmissionException,
  setSubmissionSchedule,
  setSubmissionSetting,
  updateCarrier,
  updateSite,
  type PerformanceRpcResult,
} from './repository'

const PERFORMANCE_PATH = '/performance'
const SUMMARY_PATH = '/performance/summary'
const SUBMISSION_PATH = '/performance/submission-settings'
const SCHEDULE_PATH = '/performance/schedule'
const MASTER_PATH = '/settings/performance'

/**
 * 本人が未提出の過去日を登録できる日数。
 * DB の app.performance_submit_window_days() と一致させること。
 */
const SUBMIT_WINDOW_DAYS = 3

/**
 * JST の今日。
 *
 * ドメイン層は現在時刻を持てない（規約で Date.now を禁止している）ため、
 * ここで求めて引数として渡す。
 * 'sv-SE' ロケールは 'YYYY-MM-DD' を返す。
 */
function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

function rpcMessage(result: PerformanceRpcResult): string {
  return performanceReasonMessage(result.reason ?? '')
}

/**
 * フォームから明細を読む。
 *
 * 画面は `entries.<index>.<項目>` の名前で送る。
 * 行を削除しても index が飛ぶことがあるため、件数ではなく
 * 送られてきた carrier_id の有無で行を数える。
 */
function readEntries(formData: FormData): EntryInput[] {
  const entries: EntryInput[] = []

  for (let index = 0; index < MAX_ENTRIES_PER_DAY; index += 1) {
    const carrierId = text(formData, `entries.${index}.carrier_id`)
    const siteId = text(formData, `entries.${index}.site_id`)
    const clientId = text(formData, `entries.${index}.client_id`)

    // 3 つすべて空の行は「画面に出ていない行」なので飛ばす
    if (carrierId === null && siteId === null && clientId === null) continue

    const counts = { ...ZERO_COUNTS }

    for (const item of PERFORMANCE_ITEMS) {
      // integer() は全角数字とカンマを正規化する（スマホの入力で混ざる）
      counts[item] = integer(formData, `entries.${index}.${item}`) ?? 0
    }

    entries.push({
      carrierId: carrierId ?? '',
      siteId: siteId ?? '',
      clientId: clientId ?? '',
      counts,
    })
  }

  return entries
}

// =============================================================================
// 実績の登録・編集
// =============================================================================

export async function savePerformanceDayAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.create')

  const dayId = text(formData, 'day_id')
  const requestedMemberId = text(formData, 'member_id')
  const isAdmin = can(context.role, 'performance.manage')

  // 代理入力は管理者のみ。指定が無ければ自分の分として扱う。
  const memberId = requestedMemberId ?? context.memberId
  if (memberId !== context.memberId && !isAdmin) {
    return failure('他の人の実績は管理者のみ登録・修正できます。')
  }

  const workDate = text(formData, 'work_date')
  if (workDate === null) {
    return failure('使用日を入力してください。', { work_date: '使用日を入力してください。' })
  }

  const workedRaw = text(formData, 'worked')
  if (workedRaw !== 'true' && workedRaw !== 'false') {
    return failure('稼働あり／なしを選んでください。', {
      worked: '稼働あり／なしを選んでください。',
    })
  }
  const worked = workedRaw === 'true'

  // マスタを引いて、現場とキャリアの対応を検証に渡す
  const [carriers, sites] = await Promise.all([
    listCarriers(context.organizationId, { activeOnly: true }),
    listSites(context.organizationId, { activeOnly: true }),
  ])

  const validation = validateDayInput(
    {
      workDate,
      worked,
      note: text(formData, 'note'),
      entries: readEntries(formData),
    },
    {
      today: todayInJst(),
      submitWindowDays: SUBMIT_WINDOW_DAYS,
      isAdmin,
      isEditing: dayId !== null,
      siteCarrier: new Map(sites.map((site) => [site.id, site.carrierId])),
      carrierUsage: new Map(carriers.map((carrier) => [carrier.id, carrier.usage])),
      clientRequired: context.settings.performance_client_enabled,
    },
  )

  if (!validation.ok) {
    return failure('入力内容を確認してください。', toFieldErrors(validation.errors))
  }

  // 明細の下の交通費の欄（会社設定で有効なとき）。区間は金額とセットで必須。
  // 誤りがあれば実績も保存しない（直してから 1 回で登録できるように）
  const transportInput = readPerformanceTransport(context, formData, validation.input.worked)
  if (transportInput.error !== null) {
    return failure(transportInput.error.message, {
      [transportInput.error.field]: transportInput.error.message,
    })
  }

  const result = await savePerformanceDay({
    dayId,
    memberId,
    workDate: validation.input.workDate,
    worked: validation.input.worked,
    note: validation.input.note,
    entries: toEntriesJson(validation.input.entries),
  })

  if (!result.ok) {
    // 二重登録のときは既存の記録へ誘導する（黙って上書きしない）
    if (result.reason === 'duplicate_day') {
      const existing = await findDayByMemberAndDate(context.organizationId, memberId, workDate)
      return failure(
        existing === null
          ? rpcMessage(result)
          : 'この日の実績はすでに登録されています。一覧からその日を開いて編集してください。',
      )
    }
    return failure(rpcMessage(result))
  }

  const created = result['created'] === true
  const savedDayId =
    typeof result['performance_day_id'] === 'string' ? result['performance_day_id'] : null

  await recordAudit(context, {
    action: created ? 'performance.submitted' : 'performance.updated',
    targetType: 'performance_day',
    targetId: savedDayId,
    after: {
      member_id: memberId,
      work_date: validation.input.workDate,
      worked: validation.input.worked,
      entry_count: validation.input.entries.length,
      // 本人以外が入れた場合に後から追えるようにする
      on_behalf: memberId !== context.memberId,
    },
  })

  // LINE への通知はここでは出さない。
  //   登録のたびに送ると「人数 × 出勤日数」ぶん通数が増え、無料枠 200 通を
  //   すぐに使い切る。夜に 1 回まとめて提出状況を送る形にした
  //   （/api/cron/performance-daily）。
  revalidatePath(PERFORMANCE_PATH)
  revalidatePath(SUMMARY_PATH)
  if (savedDayId !== null) revalidatePath(`${PERFORMANCE_PATH}/${savedDayId}`)

  if (!validation.input.worked) {
    return success('稼働なしとして登録しました。')
  }

  const transportNote =
    transportInput.amount === null
      ? ''
      : await saveTransportFromPerformance(context, {
          memberId,
          workDate: validation.input.workDate,
          siteId: validation.input.entries[0]?.siteId ?? null,
          amount: transportInput.amount,
          route: transportInput.route,
        })

  return success(
    (created
      ? `実績を登録しました（明細 ${validation.input.entries.length} 件）。`
      : `実績を更新しました（明細 ${validation.input.entries.length} 件）。`) + transportNote,
  )
}

/**
 * 実績の登録画面の交通費の欄を読む（入力は 1 画面で終わらせる。2026-10-13 利用者の指示）。
 * 空欄なら何もしない。金額を入れたら区間も必須。
 */
function readPerformanceTransport(
  context: Awaited<ReturnType<typeof requireMember>>,
  formData: FormData,
  worked: boolean,
): { amount: number | null; route: string; error: { field: string; message: string } | null } {
  const none = { amount: null, route: '', error: null }
  if (!worked) return none
  if (!context.settings.performance_transport_input) return none
  if (!can(context.role, 'expense.create')) return none

  const amount = integer(formData, 'transport_amount')
  if (amount === null || amount <= 0) return none
  if (amount > MAX_TRANSPORT_AMOUNT) {
    return {
      ...none,
      error: {
        field: 'transport_amount',
        message: `交通費は ${MAX_TRANSPORT_AMOUNT.toLocaleString('ja-JP')} 円までです。金額を確かめてください。`,
      },
    }
  }
  const route = (text(formData, 'transport_route') ?? '').trim()
  if (route === '') {
    return {
      ...none,
      error: {
        field: 'transport_route',
        message: '交通費の区間を入れてください（例: 新宿〜町田）。',
      },
    }
  }
  return { amount, route, error: null }
}

/**
 * 実績と一緒に入れた交通費を、その日の交通費（経費）として申請する。
 *
 * - 内容はその日の現場名（明細の最初の現場）。区間は記録として残す
 * - 保存と権限・状態の判定は交通費の画面と同じ DB 関数。申請済み以降は書き換えない（skipped）
 * - 交通費の保存に失敗しても実績の登録は取り消さない（実績は保存済み）。結果は文で返す
 *
 * @returns 登録結果の文の後ろに付ける一文（先頭に改行）
 */
async function saveTransportFromPerformance(
  context: Awaited<ReturnType<typeof requireMember>>,
  target: {
    memberId: string
    workDate: string
    siteId: string | null
    amount: number
    route: string
  },
): Promise<string> {
  try {
    const result = await saveTransportExpenses({
      memberId: target.memberId,
      rows: [
        {
          used_on: target.workDate,
          amount: target.amount,
          site_id: target.siteId === '' ? null : target.siteId,
          destination: target.siteId === null || target.siteId === '' ? '交通費' : null,
          route: target.route,
          round_trip: false,
        },
      ],
      submit: true,
    })

    if (!result.ok) {
      return result.reason === 'transport_category_missing'
        ? '\n交通費は申請できませんでした（交通費を入れる勘定科目が見つかりません。管理者に伝えてください）。'
        : '\n交通費は申請できませんでした。カレンダーから入れ直してください。'
    }
    if (typeof result['skipped'] === 'number' && result['skipped'] > 0) {
      return '\nこの日の交通費はすでに申請済みのため、変えていません。'
    }

    await recordAudit(context, {
      action: 'expense.transport_saved',
      targetType: 'organization_member',
      targetId: target.memberId,
      after: {
        from: 'performance',
        used_on: target.workDate,
        amount: target.amount,
        submitted: true,
      },
    })
    revalidatePath('/expenses')
    revalidatePath('/expenses/transport')
    revalidatePath('/approvals')

    return `\n交通費 ${target.amount.toLocaleString('ja-JP')} 円を申請しました。`
  } catch (cause) {
    console.error('[performance] 交通費の保存に失敗しました', cause)
    return '\n交通費は申請できませんでした。カレンダーから入れ直してください。'
  }
}

export async function deletePerformanceDayAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.create')

  const dayId = requiredText(formData, 'day_id')
  if (dayId === '') return failure('対象の実績が指定されていません。')

  // 監査ログに「何を消したか」を残すため、消す前の内容を読む
  const before = await getDay(context.organizationId, dayId)

  const result = await deletePerformanceDay(dayId)
  if (!result.ok) return failure(rpcMessage(result))

  await recordAudit(context, {
    action: 'performance.deleted',
    targetType: 'performance_day',
    targetId: dayId,
    before:
      before === null
        ? null
        : {
            member_id: before.memberId,
            work_date: before.workDate,
            worked: before.worked,
            entry_count: before.entries.length,
          },
  })

  revalidatePath(PERFORMANCE_PATH)
  revalidatePath(SUMMARY_PATH)

  // 詳細画面から消すと、その画面が指している実績はもう無い。
  // ここで戻らずに再描画すると「404 This page could not be found.」が出て、
  // 消せたのか失敗したのか分からなくなる。一覧へ送り、そこで結果を伝える。
  redirect(`${PERFORMANCE_PATH}?deleted=1`)
}

// =============================================================================
// 提出設定
// =============================================================================

function readWeekdays(formData: FormData): Weekday[] {
  return WEEKDAYS.filter((day) => checkbox(formData, `weekday_${day}`))
}

export async function saveSubmissionSettingAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.manage')

  const memberId = requiredText(formData, 'member_id')
  if (memberId === '') return failure('対象のメンバーが指定されていません。')

  const isRequired = checkbox(formData, 'is_required')
  const weekdays = readWeekdays(formData)
  // 「曜日で決める」か「出勤予定で決める」か（023）
  const usesSchedule = requiredText(formData, 'decided_by') === 'schedule'

  // 出勤予定で決める人は曜日を使わないので、曜日が空でも構わない
  if (isRequired && !usesSchedule && weekdays.length === 0) {
    return failure('提出対象にする場合は、曜日を 1 つ以上選んでください。', {
      [`weekdays_${memberId}`]:
        '曜日を 1 つ以上選んでください。シフト制の場合は「出勤予定で決める」を選んでください。',
    })
  }

  const result = await setSubmissionSetting({
    memberId,
    isRequired,
    weekdays,
    usesSchedule,
    note: text(formData, 'note'),
  })

  if (!result.ok) return failure(rpcMessage(result))

  await recordAudit(context, {
    action: 'performance_submission.changed',
    targetType: 'performance_submission_setting',
    targetId: typeof result['setting_id'] === 'string' ? result['setting_id'] : null,
    after: { member_id: memberId, is_required: isRequired, weekdays, uses_schedule: usesSchedule },
  })

  revalidatePath(SUBMISSION_PATH)
  revalidatePath(SUMMARY_PATH)

  return success(isRequired ? '提出対象として保存しました。' : '提出対象から外しました。')
}

/**
 * 提出対象を日単位で決める（管理者のみ）。
 *
 * 【なぜ曜日の設定だけでは足りないか】
 *   シフトが不定の人は曜日で決められない。
 *   その人たちは休みの日がすべて「未提出」として並び、
 *   提出状況の画面が赤いだけの画面になって使われなくなる。
 *
 * 【事前も事後も同じ入口】
 *   これから休む日を先に外すのも、休みだった日をあとから外すのも、
 *   同じ操作にする。日付の制限を付けないのはそのためである
 *   （未来日を外せないと「事前」ができない）。
 *
 * 【実績そのものには触らない】
 *   対象外にしても登録済みの実績は消えないし、集計からも外れない。
 *   変わるのは提出状況の見え方だけである。
 */
export async function saveSubmissionExceptionAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.manage')

  const memberId = requiredText(formData, 'member_id')
  if (memberId === '') return failure('対象のメンバーが指定されていません。')

  const workDate = text(formData, 'work_date')
  if (workDate === null || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
    return failure('日付を入力してください。', { work_date: '日付を入力してください。' })
  }

  // 'required' / 'excluded' / 'clear' の 3 択。
  // 「対象外にする」と「個別設定を取り消す」は結果が違うため分けている。
  const decision = text(formData, 'decision')
  if (decision !== 'required' && decision !== 'excluded' && decision !== 'clear') {
    return failure('この日の扱いを選んでください。')
  }

  const result = await setSubmissionException({
    memberId,
    workDate,
    isRequired: decision === 'required',
    note: text(formData, 'note'),
    clear: decision === 'clear',
  })

  if (!result.ok) return failure(rpcMessage(result))

  await recordAudit(context, {
    action: 'performance_submission.exception_changed',
    targetType: 'performance_submission_exception',
    targetId: typeof result['exception_id'] === 'string' ? result['exception_id'] : null,
    after: { member_id: memberId, work_date: workDate, decision },
  })

  revalidatePath(SUBMISSION_PATH)
  revalidatePath(SUMMARY_PATH)

  if (decision === 'clear') return success(`${workDate} の個別設定を取り消しました。`)
  return success(
    decision === 'required'
      ? `${workDate} を提出対象にしました。`
      : `${workDate} を提出対象から外しました。`,
  )
}

/**
 * 提出設定が無いメンバーをまとめて提出対象にする。
 *
 * 新しく入った人を 1 人ずつ設定していくと漏れるため、
 * 「未設定の全員を対象にする」を 1 回で行えるようにする。
 */
export async function enableSubmissionForUnsetAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.manage')

  const ids = formData
    .getAll('member_ids')
    .filter((value): value is string => typeof value === 'string' && value !== '')

  if (ids.length === 0) return failure('対象のメンバーがいません。')

  let saved = 0
  const failed: string[] = []

  for (const memberId of ids) {
    const result = await setSubmissionSetting({
      memberId,
      isRequired: true,
      weekdays: WEEKDAYS,
      // 既定は曜日（毎日）。シフト制の会社は、設定の画面で切り替える
      usesSchedule: false,
      note: null,
    })
    if (result.ok) {
      saved += 1
    } else {
      failed.push(memberId)
    }
  }

  if (saved > 0) {
    await recordAudit(context, {
      action: 'performance_submission.changed',
      targetType: 'performance_submission_setting',
      targetId: null,
      after: { bulk: true, member_ids: ids, saved },
    })
  }

  revalidatePath(SUBMISSION_PATH)
  revalidatePath(SUMMARY_PATH)

  if (failed.length > 0) {
    return failure(`${saved} 名を提出対象にしましたが、${failed.length} 名は設定できませんでした。`)
  }

  return success(`${saved} 名を提出対象にしました（毎日提出）。`)
}

// =============================================================================
// マスタ（キャリア）
// =============================================================================

function readUsage(formData: FormData) {
  return {
    mnp: checkbox(formData, 'uses_mnp'),
    new: checkbox(formData, 'uses_new'),
    up: checkbox(formData, 'uses_up'),
    card: checkbox(formData, 'uses_card'),
    denki: checkbox(formData, 'uses_denki'),
    hikari: checkbox(formData, 'uses_hikari'),
    extra1: checkbox(formData, 'uses_extra1'),
    extra2: checkbox(formData, 'uses_extra2'),
    extra3: checkbox(formData, 'uses_extra3'),
    extra4: checkbox(formData, 'uses_extra4'),
  }
}

/** キャリア・会社名の長さの上限。画面と CSV で扱える長さにする */
const MASTER_NAME_MAX = 40

export async function createCarrierAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  // 画面の呼び名は code＝キャリア、name＝会社名（029。利用者の指示 2026-10-23）
  const code = requiredText(formData, 'code')
  const name = requiredText(formData, 'name')
  const usage = readUsage(formData)

  if (code === '' || code.length > MASTER_NAME_MAX) {
    return failure('キャリアを入力してください。', {
      code: `キャリアを ${MASTER_NAME_MAX} 文字までで入力してください（例: docomo）。`,
    })
  }
  if (name === '' || name.length > MASTER_NAME_MAX) {
    return failure('会社名を入力してください。', {
      name: `会社名を ${MASTER_NAME_MAX} 文字までで入力してください。`,
    })
  }
  if (!Object.values(usage).some(Boolean)) {
    return failure('実績項目を 1 つ以上選んでください。', {
      uses_mnp: 'このキャリアで扱う実績項目を 1 つ以上選んでください。',
    })
  }

  // キャリアと会社名が両方同じときだけ重複（どちらかが違えば別の行として登録できる）
  const existing = await listCarriers(context.organizationId)
  if (existing.some((carrier) => carrier.code === code && carrier.name === name)) {
    return failure('このキャリアと会社名の組み合わせは既に登録されています。', {
      name: `「${code}／${name}」は既に登録されています。`,
    })
  }

  const sortOrder = integer(formData, 'sort_order') ?? existing.length + 1

  const carrierId = await insertCarrier(context.organizationId, context.userId, {
    code,
    name,
    sortOrder,
    usage,
  })

  await recordAudit(context, {
    action: 'performance_carrier.created',
    targetType: 'performance_carrier',
    targetId: carrierId,
    after: { code, name, sort_order: sortOrder, usage },
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(`${PERFORMANCE_PATH}/new`)

  return success(`「${code}／${name}」を追加しました。`)
}

export async function editCarrierAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const carrierId = requiredText(formData, 'carrier_id')
  if (carrierId === '') return failure('対象のキャリアが指定されていません。')

  const name = requiredText(formData, 'name')
  if (name === '' || name.length > MASTER_NAME_MAX) {
    return failure(`会社名を ${MASTER_NAME_MAX} 文字までで入力してください。`)
  }

  const usage = readUsage(formData)
  if (!Object.values(usage).some(Boolean)) {
    return failure('実績項目を 1 つ以上選んでください。')
  }

  const existing = await listCarriers(context.organizationId)
  const before = existing.find((carrier) => carrier.id === carrierId)
  if (before === undefined) return failure('対象のキャリアが見つかりません。')

  if (
    existing.some(
      (carrier) => carrier.id !== carrierId && carrier.code === before.code && carrier.name === name,
    )
  ) {
    return failure(`「${before.code}／${name}」は既に登録されています。`)
  }

  const isActive = checkbox(formData, 'is_active')
  const sortOrder = integer(formData, 'sort_order') ?? before.sortOrder

  await updateCarrier(context.organizationId, carrierId, context.userId, {
    name,
    sortOrder,
    isActive,
    usage,
  })

  await recordAudit(context, {
    action: isActive ? 'performance_carrier.updated' : 'performance_carrier.deactivated',
    targetType: 'performance_carrier',
    targetId: carrierId,
    before: {
      name: before.name,
      sort_order: before.sortOrder,
      is_active: before.isActive,
      usage: before.usage,
    },
    after: { name, sort_order: sortOrder, is_active: isActive, usage },
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(`${PERFORMANCE_PATH}/new`)

  return success(isActive ? `「${name}」を更新しました。` : `「${name}」を無効にしました。`)
}

// =============================================================================
// マスタ（現場）
// =============================================================================

export async function createSiteAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const carrierId = requiredText(formData, 'carrier_id')
  const name = requiredText(formData, 'name')
  const weekStart = readWeekStart(formData)

  if (weekStart === null) {
    return failure('週のはじまりの曜日を選んでください。', {
      week_start: '週次の集計で、この現場の週が始まる曜日を選んでください。',
    })
  }
  if (carrierId === '') {
    return failure('キャリアを選んでください。', { carrier_id: 'キャリアを選んでください。' })
  }
  if (name === '') {
    return failure('現場名を入力してください。', { name: '現場名を入力してください。' })
  }

  const [carriers, sites] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
  ])

  const carrier = carriers.find((item) => item.id === carrierId)
  if (carrier === undefined) {
    return failure('キャリアが見つかりません。', { carrier_id: '選び直してください。' })
  }

  // 同名でもキャリアが違えば別の現場。同名 + 同キャリアだけを拒否する。
  if (sites.some((site) => site.name === name && site.carrierId === carrierId)) {
    return failure('この現場は既に登録されています。', {
      name: `「${name}（${carrier.label}）」は既に登録されています。`,
    })
  }

  const siteId = await insertSite(context.organizationId, context.userId, {
    carrierId,
    name,
    weekStart,
  })

  await recordAudit(context, {
    action: 'performance_site.created',
    targetType: 'performance_site',
    targetId: siteId,
    after: { name, carrier_id: carrierId, carrier_name: carrier.label, week_start: weekStart },
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(`${PERFORMANCE_PATH}/new`)

  return success(`現場「${name}（${carrier.label}）」を追加しました。`)
}

export async function editSiteAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const siteId = requiredText(formData, 'site_id')
  if (siteId === '') return failure('対象の現場が指定されていません。')

  const name = requiredText(formData, 'name')
  if (name === '') {
    return failure('現場名を入力してください。', { name: '現場名を入力してください。' })
  }

  const sites = await listSites(context.organizationId)
  const before = sites.find((site) => site.id === siteId)
  if (before === undefined) return failure('対象の現場が見つかりません。')

  if (
    sites.some(
      (site) => site.id !== siteId && site.name === name && site.carrierId === before.carrierId,
    )
  ) {
    return failure('同じ名前の現場が既にあります。', {
      name: `「${name}」は同じキャリアで既に使われています。`,
    })
  }

  const isActive = checkbox(formData, 'is_active')
  const weekStart = readWeekStart(formData)
  if (weekStart === null) return failure('週のはじまりの曜日を選んでください。')

  await updateSite(context.organizationId, siteId, context.userId, { name, isActive, weekStart })

  await recordAudit(context, {
    action: isActive ? 'performance_site.updated' : 'performance_site.deactivated',
    targetType: 'performance_site',
    targetId: siteId,
    before: { name: before.name, is_active: before.isActive, week_start: before.weekStart },
    after: { name, is_active: isActive, week_start: weekStart },
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(`${PERFORMANCE_PATH}/new`)

  return success(isActive ? `「${name}」を更新しました。` : `「${name}」を無効にしました。`)
}

/** 週のはじまりの曜日（現場の登録・変更で必須。029） */
function readWeekStart(formData: FormData): Weekday | null {
  const value = text(formData, 'week_start')
  return (WEEKDAYS as readonly string[]).includes(value ?? '') ? (value as Weekday) : null
}

// =============================================================================
// マスタの削除（029）
//
// 【過去の実績も消す】（利用者の選択 2026-10-23「過去の実績も削除」）
//   削除した現場（キャリアなら、その下のすべての現場）で登録した実績の明細を消す。
//   戻せないので、画面で「過去の実績も消える」ことへの確認を必須にする。
//   マスタの行は論理削除（交通費＝会計の記録が参照しているため）。監査ログは残る。
// =============================================================================

async function deleteMaster(
  formData: FormData,
  kind: 'site' | 'carrier',
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const id = requiredText(formData, kind === 'site' ? 'site_id' : 'carrier_id')
  if (id === '') return failure('削除する対象が指定されていません。')
  if (!checkbox(formData, 'confirm')) {
    return failure('「過去の実績も消えることを確認しました」にチェックを入れてから削除してください。')
  }

  const [carriers, sites] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
  ])
  const label =
    kind === 'site'
      ? (() => {
          const site = sites.find((item) => item.id === id)
          const carrier = carriers.find((item) => item.id === site?.carrierId)
          return site === undefined ? null : `${site.name}（${carrier?.label ?? '—'}）`
        })()
      : (carriers.find((item) => item.id === id)?.label ?? null)
  if (label === null) return failure('削除する対象が見つかりません。画面を再読み込みしてください。')

  const result = await deletePerformanceMaster(kind, id)
  if (!result.ok) {
    return failure(
      result.reason === 'forbidden'
        ? '削除できるのは管理者・オーナーだけです。'
        : '削除できませんでした。画面を再読み込みしてから、もう一度お試しください。',
    )
  }

  const entries = typeof result['deleted_entries'] === 'number' ? result['deleted_entries'] : 0
  await recordAudit(context, {
    action: kind === 'site' ? 'performance_site.deleted' : 'performance_carrier.deleted',
    targetType: kind === 'site' ? 'performance_site' : 'performance_carrier',
    targetId: id,
    before: { label },
    after: { deleted_entries: entries, deleted_sites: result['deleted_sites'] ?? null },
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(PERFORMANCE_PATH)
  revalidatePath(SUMMARY_PATH)

  return success(`「${label}」を削除しました（実績の明細 ${entries} 件も削除しました）。`)
}

export async function deleteSiteAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return deleteMaster(formData, 'site')
}

export async function deleteCarrierAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return deleteMaster(formData, 'carrier')
}

// =============================================================================
// 出勤予定（023）
//
// 【自分の分は本人、他人の分は管理者】
//   シフトを一番よく知っているのは本人である。管理者だけが入力できると、
//   人数が増えたぶん管理者の作業が増え、やがて入力されなくなる。
//   入力されなければ提出状況そのものが意味を失う。
//   最終的な判定は DB 関数が行う。ここでは分かりやすい文言にして返すだけ。
// =============================================================================

export async function saveSubmissionScheduleAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'performance.create')

  const memberId = requiredText(formData, 'member_id')
  if (memberId === '') return failure('対象のメンバーが指定されていません。')

  const year = integer(formData, 'year')
  const month = integer(formData, 'month')
  if (year === null || month === null || month < 1 || month > 12) {
    return failure('対象の月が正しくありません。画面を再読み込みしてください。')
  }

  // 他人の分を保存できるのは管理者だけ。DB でも同じ判定をする
  const isSelf = memberId === context.memberId
  if (!isSelf && !can(context.role, 'performance.manage')) {
    return failure('ほかの人の出勤予定を変更する権限がありません。')
  }

  // カレンダーで入れた交通費（会社設定で有効なときだけ）。
  // 先に検査して、誤りがあれば予定も保存しない（直してから 1 回で保存できるように）
  const transportCells = readCalendarTransport(formData)
  const transportPick =
    transportCells.length > 0 &&
    context.settings.performance_transport_input &&
    can(context.role, 'expense.create')
      ? pickCalendarTransport(transportCells, todayInJst())
      : { rows: [], errors: [] }
  // 交通費は「実績（稼働あり）を登録した日」だけ（利用者の運用、2026-10-13）。
  // 内容をその日の現場名にするためでもある。画面でも欄を出さないが、ここでも確かめる
  if (transportPick.rows.length > 0) {
    const dates = transportPick.rows.map((row) => row.date).sort()
    const workedDays = await listDays(context.organizationId, {
      memberId,
      from: dates[0],
      to: dates[dates.length - 1],
    })
    const worked = new Set(workedDays.filter((day) => day.worked).map((day) => day.workDate))
    for (const row of transportPick.rows) {
      if (!worked.has(row.date)) {
        transportPick.errors.push(
          `${Number(row.date.slice(5, 7))}月${Number(row.date.slice(8, 10))}日: 実績（稼働あり）を登録した日だけ交通費を入れられます。先にその日の実績を登録してください。`,
        )
      }
    }
  }
  if (transportPick.errors.length > 0) {
    return failure(`交通費を確認してください。\n${transportPick.errors.join('\n')}`)
  }

  // 画面から送られるのは、選んだ日のチェックボックスだけ
  const dates = formData
    .getAll('dates')
    .filter((value): value is string => typeof value === 'string')
    .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))

  const result = await setSubmissionSchedule({
    memberId,
    year,
    month,
    dates,
    note: text(formData, 'note'),
  })

  if (!result.ok) return failure(rpcMessage(result))

  await recordAudit(context, {
    action: 'performance_submission.changed',
    targetType: 'performance_submission_setting',
    targetId: memberId,
    after: {
      member_id: memberId,
      year,
      month,
      required_days: result['required_days'] ?? dates.length,
    },
  })

  revalidatePath(SCHEDULE_PATH)
  revalidatePath(SUBMISSION_PATH)
  revalidatePath(SUMMARY_PATH)
  revalidatePath(PERFORMANCE_PATH)

  const transportNote =
    transportPick.rows.length === 0
      ? ''
      : await submitCalendarTransport(context, memberId, transportPick.rows)

  const saved = typeof result['required_days'] === 'number' ? result['required_days'] : dates.length
  return success(
    (saved === 0
      ? `${year}年${month}月の出勤予定を空にしました。この月は提出対象の日がありません。`
      : `${year}年${month}月の出勤予定を ${saved} 日で保存しました。`) + transportNote,
  )
}

/** カレンダーの交通費の欄を読む（`transport.<日付>` / `transport_route.<日付>` と、それぞれの開いたときの値）。 */
function readCalendarTransport(formData: FormData): CalendarTransportCell[] {
  return formData
    .getAll('transport_dates')
    .filter(
      (value): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value),
    )
    .map((date) => ({
      date,
      amount: text(formData, `transport.${date}`) ?? '',
      initial: text(formData, `transport_initial.${date}`) ?? '',
      route: text(formData, `transport_route.${date}`) ?? '',
      initialRoute: text(formData, `transport_route_initial.${date}`) ?? '',
      // 申請済み以降の日は画面から送らない。万一送られても DB が書き換えない（skipped）
      locked: false,
    }))
}

/**
 * カレンダーで入れた交通費を申請する（入れた時点で申請。過ぎた日だけ）。
 *
 * 現場はその日の実績の最初の明細から取る（行き先の名前として残すため）。実績が無い日は空。
 * 保存と権限・状態の判定は交通費の画面と同じ DB 関数が行う。申請済み以降の日は変えない。
 *
 * @returns 結果の文の後ろに付ける一文（先頭に改行）
 */
async function submitCalendarTransport(
  context: Awaited<ReturnType<typeof requireMember>>,
  memberId: string,
  rows: ReadonlyArray<{ date: string; amount: number; route: string | null }>,
): Promise<string> {
  try {
    // 交通費の「内容」はその日の現場名にする（利用者の指示 2026-10-13。区間は記録として残すが内容には使わない）。
    // 交通費は実績を登録した日だけ入れられるので、その日の現場が必ずある
    const dates = rows.map((row) => row.date).sort()
    const days = await listDays(context.organizationId, {
      memberId,
      from: dates[0],
      to: dates[dates.length - 1],
    })
    const siteOf = (date: string): string | null =>
      days.find((day) => day.workDate === date)?.entries[0]?.siteId ?? null

    const result = await saveTransportExpenses({
      memberId,
      rows: rows.map((row) => ({
        used_on: row.date,
        amount: row.amount,
        site_id: siteOf(row.date),
        // 現場が分からない日は、区間が内容に入らないよう「交通費」を行き先にする
        destination: siteOf(row.date) === null ? '交通費' : null,
        route: row.route,
        round_trip: false,
      })),
      submit: true,
    })

    if (!result.ok) {
      return result.reason === 'transport_category_missing'
        ? '\n交通費は申請できませんでした（交通費を入れる勘定科目が見つかりません。管理者に伝えてください）。'
        : '\n交通費は申請できませんでした。経費 →「交通費」の画面から入れてください。'
    }

    const skipped = typeof result['skipped'] === 'number' ? result['skipped'] : 0
    const total = rows.reduce((sum, row) => sum + row.amount, 0)

    await recordAudit(context, {
      action: 'expense.transport_saved',
      targetType: 'organization_member',
      targetId: memberId,
      after: { from: 'calendar', days: rows.length, total, submitted: true, skipped },
    })
    revalidatePath('/expenses')
    revalidatePath('/expenses/transport')
    revalidatePath('/approvals')

    const applied = rows.length - skipped
    return (
      `\n交通費 ${applied} 日分を申請しました。` +
      (skipped > 0 ? `（${skipped} 日はすでに申請済みのため変えていません）` : '')
    )
  } catch (cause) {
    console.error('[performance] カレンダーの交通費の保存に失敗しました', cause)
    return '\n交通費は申請できませんでした。経費 →「交通費」の画面から入れてください。'
  }
}
