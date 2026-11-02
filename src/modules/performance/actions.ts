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

import {
  PERFORMANCE_ITEMS,
  performanceReasonMessage,
  ZERO_COUNTS,
  type PerformanceItem,
} from './domain/performance'
import { WEEKDAYS, type Weekday } from './domain/submission'
import {
  MAX_ENTRIES_PER_DAY,
  SUBMIT_WINDOW_DAYS,
  toEntriesJson,
  toFieldErrors,
  validateDayInput,
  type EntryInput,
} from './domain/validate'
import { periodFor, planWeekChange, WEEK_CHANGE_MESSAGES, weekStartOf } from './domain/weekly'
import {
  deletePerformanceDay,
  deletePerformanceMaster,
  findDayByMemberAndDate,
  getDay,
  insertBusiness,
  insertCarrier,
  insertSite,
  listBusinesses,
  listCarriers,
  listDays,
  listSites,
  listSiteWeekOverrides,
  savePerformanceDay,
  saveSiteWeekStarts,
  setSubmissionException,
  setSubmissionSchedule,
  setSubmissionSetting,
  updateBusiness,
  updateCarrier,
  updateSite,
  type BusinessValues,
  type PerformanceRpcResult,
} from './repository'

const PERFORMANCE_PATH = '/performance'
const SUMMARY_PATH = '/performance/summary'
const SUBMISSION_PATH = '/performance/submission-settings'
const SCHEDULE_PATH = '/performance/schedule'
const MASTER_PATH = '/settings/performance'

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
  const isAdmin = can(context.access, 'performance.manage')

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
      if (existing === null) return failure(rpcMessage(result))
      // 一覧から探させずに、その日の記録を開く（登録の画面を直接開いたときと同じ案内）（2026-11-01）
      redirect(`/performance/${existing.id}?reason=duplicate`)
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
  if (!can(context.access, 'expense.create')) return none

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

  // 画面の呼び名は code＝1 段目（携帯販売ならキャリア）、name＝2 段目（会社名）（029・032）
  const businesses = await listBusinesses(context.organizationId)
  const business = businesses.find((item) => item.id === text(formData, 'business_id'))
  if (business === undefined) return failure('事業が見つかりません。画面を再読み込みしてください。')
  const { level1, level2 } = business.levels

  const code = requiredText(formData, 'code')
  // 2 段目を使わない事業では、1 段目の名前をそのまま 2 段目にも入れる
  const name = level2 === null ? code : requiredText(formData, 'name')
  const usage = readUsage(formData)

  if (code === '' || code.length > MASTER_NAME_MAX) {
    return failure(`${level1}を入力してください。`, {
      code: `${level1}を ${MASTER_NAME_MAX} 文字までで入力してください。`,
    })
  }
  if (name === '' || name.length > MASTER_NAME_MAX) {
    return failure(`${level2 ?? level1}を入力してください。`, {
      name: `${level2 ?? level1}を ${MASTER_NAME_MAX} 文字までで入力してください。`,
    })
  }
  if (!Object.values(usage).some(Boolean)) {
    return failure('実績項目を 1 つ以上選んでください。', {
      uses_mnp: 'このキャリアで扱う実績項目を 1 つ以上選んでください。',
    })
  }

  // 同じ事業の中で 1 段目と 2 段目が両方同じときだけ重複（どちらかが違えば別の行として登録できる）
  const existing = await listCarriers(context.organizationId, { businessId: business.id })
  if (existing.some((carrier) => carrier.code === code && carrier.name === name)) {
    return failure('この組み合わせは既に登録されています。', {
      name: `「${level2 === null ? code : `${code}／${name}`}」は既に登録されています。`,
    })
  }

  const sortOrder = integer(formData, 'sort_order') ?? existing.length + 1

  const carrierId = await insertCarrier(context.organizationId, context.userId, {
    businessId: business.id,
    code,
    name,
    sortOrder,
    usage,
  })

  await recordAudit(context, {
    action: 'performance_carrier.created',
    targetType: 'performance_carrier',
    targetId: carrierId,
    after: { business: business.name, code, name, sort_order: sortOrder, usage },
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(`${PERFORMANCE_PATH}/new`)

  return success(`「${level2 === null ? code : `${code}／${name}`}」を追加しました。`)
}

export async function editCarrierAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const carrierId = requiredText(formData, 'carrier_id')
  if (carrierId === '') return failure('対象の行が指定されていません。')

  const [all, businesses] = await Promise.all([
    listCarriers(context.organizationId),
    listBusinesses(context.organizationId),
  ])
  const before = all.find((carrier) => carrier.id === carrierId)
  if (before === undefined) return failure('対象の行が見つかりません。')
  const levels = businesses.find((item) => item.id === before.businessId)?.levels
  const existing = all.filter((carrier) => carrier.businessId === before.businessId)

  // 2 段目を使わない事業では、2 段目は 1 段目と同じ
  const name = levels?.level2 === null ? before.code : requiredText(formData, 'name')
  if (name === '' || name.length > MASTER_NAME_MAX) {
    return failure(`${levels?.level2 ?? '会社名'}を ${MASTER_NAME_MAX} 文字までで入力してください。`)
  }

  const usage = readUsage(formData)
  if (!Object.values(usage).some(Boolean)) {
    return failure('実績項目を 1 つ以上選んでください。')
  }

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

  const [carriers, sites, businesses] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
    listBusinesses(context.organizationId),
  ])

  const carrier = carriers.find((item) => item.id === carrierId)
  if (carrier === undefined) {
    return failure('キャリアが見つかりません。', { carrier_id: '選び直してください。' })
  }

  // 事業ごとの 3 段目の呼び名（携帯販売なら「現場」、保険なら「商品」など）で知らせる
  const siteLabel = businesses.find((item) => item.id === carrier.businessId)?.levels.level3 ?? '現場'

  // 同名でもキャリアが違えば別の現場。同名 + 同キャリアだけを拒否する。
  if (sites.some((site) => site.name === name && site.carrierId === carrierId)) {
    return failure(`この${siteLabel}は既に登録されています。`, {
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

  return success(`${siteLabel}「${name}（${carrier.label}）」を追加しました。`)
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
  kind: 'site' | 'carrier' | 'business',
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const id = requiredText(
    formData,
    kind === 'site' ? 'site_id' : kind === 'carrier' ? 'carrier_id' : 'business_id',
  )
  if (id === '') return failure('削除する対象が指定されていません。')
  if (!checkbox(formData, 'confirm')) {
    return failure('「過去の実績も消えることを確認しました」にチェックを入れてから削除してください。')
  }

  const [carriers, sites, businesses] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
    listBusinesses(context.organizationId),
  ])
  const label =
    kind === 'site'
      ? (() => {
          const site = sites.find((item) => item.id === id)
          const carrier = carriers.find((item) => item.id === site?.carrierId)
          return site === undefined ? null : `${site.name}（${carrier?.label ?? '—'}）`
        })()
      : kind === 'carrier'
        ? (carriers.find((item) => item.id === id)?.label ?? null)
        : (businesses.find((item) => item.id === id)?.name ?? null)
  if (label === null) return failure('削除する対象が見つかりません。画面を再読み込みしてください。')

  const result = await deletePerformanceMaster(kind, id)
  if (!result.ok) {
    return failure(
      result.reason === 'forbidden'
        ? '削除できるのは管理者・オーナーだけです。'
        : result.reason === 'last_business'
          ? '最後の 1 つの事業は削除できません。名前や項目を変えて使ってください。'
          : '削除できませんでした。画面を再読み込みしてから、もう一度お試しください。',
    )
  }

  const entries = typeof result['deleted_entries'] === 'number' ? result['deleted_entries'] : 0
  await recordAudit(context, {
    action:
      kind === 'site'
        ? 'performance_site.deleted'
        : kind === 'carrier'
          ? 'performance_carrier.deleted'
          : 'performance_business.deleted',
    targetType:
      kind === 'site' ? 'performance_site' : kind === 'carrier' ? 'performance_carrier' : 'performance_business',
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

export async function deleteBusinessAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const result = await deleteMaster(formData, 'business')
  if (result.status === 'success') redirect(MASTER_PATH)
  return result
}

// =============================================================================
// 事業（032・ADR 0019）
//
// 事業ごとに、階層の呼び名・項目の名前と使う項目・生産性と案件数の数え方を持つ。
// 管理者以上が変えられる（マスタと同じ。RLS も admin 以上）。
// =============================================================================

const BUSINESS_NAME_MAX = 40
const LEVEL_LABEL_MAX = 20
const ITEM_LABEL_MAX = 20

function readLevel(formData: FormData, name: string): string {
  return (formData.get(name)?.toString() ?? '').trim()
}

/** 事業の入力を読んで検査する。items を読まない（追加の画面）ときは既定の項目にする */
function readBusiness(
  formData: FormData,
  options: { withItems: boolean; sortOrder: number },
): { ok: true; values: BusinessValues } | { ok: false; result: ActionResult } {
  const name = readLevel(formData, 'name')
  const level1 = readLevel(formData, 'level1_label')
  const level2 = readLevel(formData, 'level2_label')
  const level3 = readLevel(formData, 'level3_label')

  if (name === '' || name.length > BUSINESS_NAME_MAX) {
    return { ok: false, result: failure(`事業の名前を ${BUSINESS_NAME_MAX} 文字までで入れてください。`, { name: '事業の名前を入れてください。' }) }
  }
  if (level1 === '' || level3 === '' || level1.length > LEVEL_LABEL_MAX || level2.length > LEVEL_LABEL_MAX || level3.length > LEVEL_LABEL_MAX) {
    return { ok: false, result: failure(`1 段目と 3 段目の呼び名を ${LEVEL_LABEL_MAX} 文字までで入れてください（2 段目は使わないなら空欄）。`) }
  }
  if (new Set([level1, level2, level3].filter((value) => value !== '')).size !== [level1, level2, level3].filter((value) => value !== '').length) {
    return { ok: false, result: failure('階層の呼び名が重なっています。それぞれ別の名前にしてください。') }
  }

  const labels: Record<string, string> = {}
  const visible: PerformanceItem[] = []
  const productivityItems: PerformanceItem[] = []
  const caseItems: PerformanceItem[] = []
  const usedNames = new Set<string>()

  for (const item of PERFORMANCE_ITEMS) {
    const label = readLevel(formData, `label_${item}`)
    const use = options.withItems ? checkbox(formData, `use_${item}`) : label !== ''
    if (label.length > ITEM_LABEL_MAX) {
      return { ok: false, result: failure(`項目の名前は ${ITEM_LABEL_MAX} 文字までにしてください。`) }
    }
    if (label !== '') labels[item] = label
    if (!use) continue
    if (label === '') {
      return { ok: false, result: failure('使う項目には名前を付けてください。', { [`label_${item}`]: '名前を入れてください。' }) }
    }
    if (usedNames.has(label)) {
      return { ok: false, result: failure(`「${label}」という名前の項目が 2 つあります。別の名前にしてください。`) }
    }
    usedNames.add(label)
    visible.push(item)
    if (!options.withItems || checkbox(formData, `prod_${item}`)) productivityItems.push(item)
    if (!options.withItems || checkbox(formData, `case_${item}`)) caseItems.push(item)
  }
  if (visible.length === 0) {
    return { ok: false, result: failure('項目を 1 つ以上入れてください。') }
  }

  const focusRaw = options.withItems ? text(formData, 'focus_item') : null
  const focusItem = focusRaw !== null && (visible as string[]).includes(focusRaw) ? focusRaw : null

  return {
    ok: true,
    values: {
      name,
      level1Label: level1,
      level2Label: level2 === '' ? null : level2,
      level3Label: level3,
      itemLabels: labels,
      itemsVisible: visible,
      productivityItems,
      focusItem,
      caseItems,
      sortOrder: integer(formData, 'sort_order') ?? options.sortOrder,
    },
  }
}

export async function createBusinessAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const businesses = await listBusinesses(context.organizationId)
  const read = readBusiness(formData, { withItems: false, sortOrder: (businesses.length + 1) * 10 })
  if (!read.ok) return read.result
  if (businesses.some((item) => item.name === read.values.name)) {
    return failure(`「${read.values.name}」という事業は既にあります。`, { name: '別の名前にしてください。' })
  }

  const id = await insertBusiness(context.organizationId, context.userId, read.values)
  await recordAudit(context, {
    action: 'performance_business.created',
    targetType: 'performance_business',
    targetId: id,
    after: read.values,
  })

  revalidatePath(MASTER_PATH)
  revalidatePath(PERFORMANCE_PATH, 'layout')
  redirect(`${MASTER_PATH}?b=${id}`)
}

export async function editBusinessAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const businesses = await listBusinesses(context.organizationId)
  const before = businesses.find((item) => item.id === text(formData, 'business_id'))
  if (before === undefined) return failure('事業が見つかりません。画面を再読み込みしてください。')

  const read = readBusiness(formData, { withItems: true, sortOrder: before.sortOrder })
  if (!read.ok) return read.result
  if (businesses.some((item) => item.id !== before.id && item.name === read.values.name)) {
    return failure(`「${read.values.name}」という事業は既にあります。`, { name: '別の名前にしてください。' })
  }

  await updateBusiness(context.organizationId, before.id, context.userId, read.values)
  await recordAudit(context, {
    action: 'performance_business.updated',
    targetType: 'performance_business',
    targetId: before.id,
    before: { name: before.name, levels: before.levels, items: before.itemSet.visible },
    after: read.values,
  })

  // 名前・項目は実績の入力・集計・マスタのすべての画面に出る
  revalidatePath(PERFORMANCE_PATH, 'layout')
  revalidatePath(MASTER_PATH)
  return success(`「${read.values.name}」を保存しました。`)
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
  if (!isSelf && !can(context.access, 'performance.manage')) {
    return failure('ほかの人の出勤予定を変更する権限がありません。')
  }

  // カレンダーで入れた交通費（会社設定で有効なときだけ）。
  // 先に検査して、誤りがあれば予定も保存しない（直してから 1 回で保存できるように）
  const transportCells = readCalendarTransport(formData)
  const transportPick =
    transportCells.length > 0 &&
    context.settings.performance_transport_input &&
    can(context.access, 'expense.create')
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

// =============================================================================
// 現場ごとの週の区切り（042・ADR 0029）
//
// 【利用者の指示 2026-11-01】
//   「現場ごとで祝日や休日が週で変わるため週の始まりと終わりの認識が異なります。
//    そのため現場単位で週の開始と終了を選択できるようにしたいです。
//    実績が基本的に当日入力なので過去のも自由自在に変更できるようにしたいです。」
//
// 1 つの週の開始日・終了日を直すと、その週の初日と、次の週の初日（終了日の翌日）を保存する。
// 前の週・次の週が 1 日以上残ることは domain/weekly.ts の planWeekChange が確かめる。
// 過去の週も直せる。週次の数字は読むたびに計算し直すので、保存した時点から変わる。
// =============================================================================

const WEEKLY_PATH = '/performance/weekly'

export async function saveSiteWeekAction(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'master.manage')

  const siteId = requiredText(formData, 'site_id')
  const weekOf = requiredText(formData, 'week_of')
  const reset = text(formData, 'intent') === 'reset'

  const site = (await listSites(context.organizationId)).find((item) => item.id === siteId)
  if (site === undefined) return failure('対象の現場が見つかりません。')
  if (site.weekStart === null) return failure('この現場は「週のはじまり」の曜日が未設定です。実績のマスタで先に選んでください。')
  // 基本の週の初日でなければ受け付けない（画面を開いた後に曜日を変えた場合など）
  if (weekStartOf(weekOf, site.weekStart) !== weekOf) {
    return failure('この現場の週のはじまりの曜日が変わっています。画面を開き直してください。')
  }

  const overrides =
    (await listSiteWeekOverrides(context.organizationId, { from: addDaysIso(weekOf, -14), to: addDaysIso(weekOf, 21) }, siteId)).get(siteId) ??
    new Map<string, string>()
  const before = periodFor(weekOf, overrides)

  // 基本に戻す: この週の初日と、次の週の初日を基本の日にする
  const from = reset ? weekOf : requiredText(formData, 'from')
  const to = reset ? addDaysIso(weekOf, 6) : requiredText(formData, 'to')
  const plan = planWeekChange({ weekOf, from, to, overrides })
  if (!plan.ok) {
    return failure(WEEK_CHANGE_MESSAGES[plan.error], { [plan.error === 'next_too_short' ? 'to' : 'from']: WEEK_CHANGE_MESSAGES[plan.error] })
  }

  try {
    await saveSiteWeekStarts(context.organizationId, context.userId, siteId, plan.rows)
  } catch (cause) {
    console.error('[performance] 週の区切りを保存できませんでした', cause)
    return failure(cause instanceof Error ? cause.message : '週の区切りを保存できませんでした。')
  }

  await recordAudit(context, {
    action: 'performance_site_week.changed',
    targetType: 'performance_site',
    targetId: siteId,
    before: { week_of: weekOf, from: before.from, to: before.to },
    after: { week_of: weekOf, from, to, reset },
  })

  revalidatePath(WEEKLY_PATH)
  revalidatePath(`${WEEKLY_PATH}/periods`)

  return success(
    reset
      ? `${site.name} の ${formatShortDate(weekOf)} の週を基本（${formatShortDate(weekOf)}〜${formatShortDate(addDaysIso(weekOf, 6))}）に戻しました。`
      : `${site.name} の週を ${formatShortDate(from)}〜${formatShortDate(to)} にしました。次の週は ${formatShortDate(addDaysIso(to, 1))} からです。`,
  )
}

function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** 'YYYY-MM-DD' → '11/3（月）' */
function formatShortDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${'日月火水木金土'[d.getUTCDay()]}）`
}
