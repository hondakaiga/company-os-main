'use server'

/**
 * 会社設定の更新（Server Action）。
 *
 * すべての Action は次の 5 ステップを守る（docs/coding-rules.md 7）。
 *   1. 認証とメンバーシップ
 *   2. 権限（RLS だけに頼らない）
 *   3. 入力検証
 *   4. 業務処理
 *   5. 監査ログ
 *
 * 【会社設定はすべてここを通る】
 *   要件 0-4「会社固有ロジックをコードにハードコードしない」を実現するための
 *   入口がこの Action。会社名・登録番号・振込先・端数処理などは
 *   ここから DB に入り、コードには一切現れない。
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { recordAudit } from '@/modules/audit/record'
import { normaliseNotifyEvents } from '@/modules/line/domain/notification'
import { requireCapability, requireMember } from '@/modules/auth/context'
import {
  failure,
  fieldErrorsFromZod,
  success,
  type ActionResult,
} from '@/modules/shared/action-result'
import {
  checkbox,
  checkedValues,
  integer,
  list,
  requiredText,
  text,
} from '@/modules/shared/form-data'

import { isPrefecture } from '@/modules/payroll/domain/rates'
import { DEFAULT_JOURNAL_ACCOUNTS, JOURNAL_ACCOUNT_KEYS } from '@/modules/payroll/domain/totals'
import { normalizeSource } from '@/modules/payroll/domain/zengin'

import { getSettings, updateOrganization, upsertSettings } from './repository'
import { organizationSettingsSchema, pickProvidedSettings } from './settings'

const SETTINGS_PATH = '/settings'

/**
 * Action の共通処理。
 * 検証に成功したら値を保存し、変更前後を監査ログに記録する。
 */
async function saveSettings(
  input: Record<string, unknown>,
  organizationName: { name: string; legalName: string | null } | null,
  successMessage: string,
): Promise<ActionResult> {
  const context = await requireMember()
  requireCapability(context, 'organization.manage')

  // 該当する key だけを取り出して検証する
  const partialSchema = organizationSettingsSchema.partial()
  const parsed = partialSchema.safeParse(input)

  if (!parsed.success) {
    return failure('入力内容を確認してください。', fieldErrorsFromZod(parsed.error.issues))
  }

  // 【この画面が送ってきた key だけを保存する】
  //   zod の .partial() は「渡されなかった key」にも .default() の値を入れて返す。
  //   parsed.data をそのまま保存すると、会社情報を保存しただけでメール設定や
  //   請求書番号の接頭辞・端数処理まで既定値で上書きされ、他の区画の設定が消える。
  //   検証は全体スキーマで行い、書き込みは input の key に絞る。
  const values = pickProvidedSettings(input, parsed.data)

  const { settings: before } = await getSettings(context.organizationId)

  if (organizationName !== null) {
    await updateOrganization(context.organizationId, {
      name: organizationName.name,
      legal_name: organizationName.legalName,
    })
  }

  await upsertSettings(context.organizationId, context.userId, values)

  const changedKeys = Object.keys(values)
  await recordAudit(context, {
    action: 'organization.settings_changed',
    targetType: 'organization',
    targetId: context.organizationId,
    before: Object.fromEntries(
      changedKeys.map((key) => [key, before[key as keyof typeof before] ?? null]),
    ),
    after: values,
  })

  revalidatePath(SETTINGS_PATH)
  return success(successMessage)
}

// ---------------------------------------------------------------------------
// 会社情報（PDF・メールに印字される）
// ---------------------------------------------------------------------------

export async function updateCompanyInfo(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const name = requiredText(formData, 'name')
  if (name === '') {
    return failure('会社名を入力してください。', { name: '会社名は必須です。' })
  }

  const registrationNumber = text(formData, 'invoice_registration_number')
  if (registrationNumber !== null && !/^T\d{13}$/.test(registrationNumber)) {
    return failure('登録番号の形式が正しくありません。', {
      invoice_registration_number: '登録番号は T に続く 13 桁の数字です（例: T1234567890123）。',
    })
  }

  return saveSettings(
    {
      invoice_registration_number: registrationNumber,
      postal_code: text(formData, 'postal_code'),
      address: text(formData, 'address'),
      tel: text(formData, 'tel'),
      contact_email: text(formData, 'contact_email'),
    },
    { name, legalName: text(formData, 'legal_name') },
    '会社情報を保存しました。',
  )
}

// ---------------------------------------------------------------------------
// 振込先
//   振込先は会社設定から public.bank_accounts へ移した（016）。
//   複数の口座を登録して請求書ごとに選ぶため、ここには保存する関数を置かない。
//   管理は modules/bank-accounts/actions.ts にある。
//   会社設定の bank_* は、移行前に発行した請求書の PDF を再生成するときの
//   予備としてだけ残している（新しく書き込む経路は無い）。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 請求書
// ---------------------------------------------------------------------------

const invoiceSettingsSchema = z.object({
  tax_round: z.enum(['ceil', 'floor', 'round']),
})

export async function updateInvoiceSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = invoiceSettingsSchema.safeParse({
    tax_round: requiredText(formData, 'tax_round'),
  })

  if (!parsed.success) {
    return failure('入力内容を確認してください。', fieldErrorsFromZod(parsed.error.issues))
  }

  return saveSettings(
    {
      ...parsed.data,
      invoice_mail_subject_template: text(formData, 'invoice_mail_subject_template') ?? undefined,
      invoice_mail_body_template: formData.get('invoice_mail_body_template') ?? undefined,
    },
    null,
    '請求書の設定を保存しました。',
  )
}

/** 請求書を使うか（2026-11-12）。無効にしても、作った請求書・取引先は消さない */
export async function updateInvoiceFeature(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const enabled = checkbox(formData, 'invoice_enabled')

  return saveSettings(
    { invoice_enabled: enabled },
    null,
    enabled
      ? '請求書を有効にしました。メニューに「請求書」（発行・未入金）と、設定に「取引先」が出ます。'
      : '請求書を無効にしました。請求書・取引先のメニューが出なくなります。作った請求書と取引先は残っています。',
  )
}

// ---------------------------------------------------------------------------
// メール
// ---------------------------------------------------------------------------

export async function updateMailSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  return saveSettings(
    {
      mail_from_address: text(formData, 'mail_from_address'),
      mail_from_name: text(formData, 'mail_from_name'),
      mail_bcc: list(formData, 'mail_bcc'),
      alert_recipients: list(formData, 'alert_recipients'),
    },
    null,
    'メール設定を保存しました。',
  )
}

// ---------------------------------------------------------------------------
// 経費・精算
// ---------------------------------------------------------------------------

export async function updateExpenseSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const reportDay = integer(formData, 'monthly_report_day')
  const limitDays = integer(formData, 'receipt_input_limit_days')

  return saveSettings(
    {
      monthly_report_day: reportDay ?? undefined,
      monthly_report_recipients: list(formData, 'monthly_report_recipients'),
      receipt_input_limit_days: limitDays ?? undefined,
      allow_self_approval: checkbox(formData, 'allow_self_approval'),
      expense_category_enabled: checkbox(formData, 'expense_category_enabled'),
    },
    null,
    '経費の設定を保存しました。',
  )
}

// ---------------------------------------------------------------------------
// 実績管理
//
// 業種特化の機能なので、使う会社だけが有効にする。
// 無効な会社では上部メニューに「実績」が出ず、画面も開かない。
// ---------------------------------------------------------------------------

export async function updatePerformanceSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const enabled = checkbox(formData, 'performance_enabled')
  const transportInput = checkbox(formData, 'performance_transport_input')
  const clientEnabled = checkbox(formData, 'performance_client_enabled')
  const leaveEnabled = checkbox(formData, 'performance_leave_request_enabled')
  const storeReports = checkbox(formData, 'performance_store_reports_enabled')
  const leaveDeadlineRaw = text(formData, 'performance_leave_request_deadline_day')
  const leaveDeadline = leaveDeadlineRaw === null ? null : Number(leaveDeadlineRaw)
  if (leaveDeadline !== null && !(Number.isInteger(leaveDeadline) && leaveDeadline >= 1 && leaveDeadline <= 28)) {
    return failure('希望休の締め切りは 1〜28 の数字で入れてください（空なら締め切りなし）。', {
      performance_leave_request_deadline_day: '1〜28',
    })
  }
  const monthlyView = checkbox(formData, 'performance_monthly_view')
  const weeklyView = checkbox(formData, 'performance_weekly_view')
  // 集計が 1 つも無いと、全体を見る画面が提出状況だけになる。どちらかは必ず使う
  if (enabled && !monthlyView && !weeklyView) {
    return failure('集計の区切りは、月次・週次の少なくとも一方を選んでください。', {
      performance_monthly_view: '月次・週次のどちらかを選んでください',
    })
  }
  const overviewLabel = text(formData, 'performance_overview_label')
  if (overviewLabel !== null && overviewLabel.length > 20) {
    return failure('タブの名前は 20 文字までにしてください。', {
      performance_overview_label: '20 文字まで',
    })
  }

  return saveSettings(
    {
      performance_enabled: enabled,
      performance_transport_input: transportInput,
      performance_client_enabled: clientEnabled,
      // 実績を使わない会社では欄が出ないので、そのときは今の値（既定は両方オン）を残す
      ...(enabled
        ? {
            performance_monthly_view: monthlyView,
            performance_weekly_view: weeklyView,
            performance_leave_request_enabled: leaveEnabled,
            performance_store_reports_enabled: storeReports,
            performance_leave_request_deadline_day: leaveDeadline,
          }
        : {}),
      ...(overviewLabel !== null ? { performance_overview_label: overviewLabel } : {}),
    },
    null,
    enabled
      ? '実績管理の設定を保存しました。上部メニューに「実績」が出ます。' +
          '先に「実績のマスタ」でキャリアと現場を登録してください' +
          (clientEnabled ? '（クライアントを記録する場合は、取引先の登録も必要です）。' : '。')
      : '実績管理を無効にしました。登録済みの実績は残っています。',
  )
}

// ---------------------------------------------------------------------------
// 給与明細（025）
// ---------------------------------------------------------------------------

export async function updatePayslipSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const enabled = checkbox(formData, 'payslip_enabled')

  return saveSettings(
    {
      payslip_enabled: enabled,
      // 賞与はオプション（036）。給与明細を使わない会社では意味が無いので一緒に切る
      payroll_bonus_enabled: enabled && checkbox(formData, 'payroll_bonus_enabled'),
      // 年末調整の申告を社員の画面から出す（041）
      payroll_year_end_self_service: enabled && checkbox(formData, 'payroll_year_end_self_service'),
    },
    null,
    enabled
      ? '給与明細を有効にしました。請求書のメニューに「給与明細」が出ます。'
      : '給与明細を無効にしました。発行済みの明細は残っています。',
  )
}

// ---------------------------------------------------------------------------
// 給与計算（031・ADR 0018）
// ---------------------------------------------------------------------------

/** '9.85' のような % の入力を読む。空欄は null、読めなければ NaN。 */
function percent(formData: FormData, name: string): number | null {
  const raw = text(formData, name)
  if (raw === null) return null
  const normalised = raw.replace(/[％%\s]/g, '').replace(/[０-９．]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xfee0),
  )
  return /^\d{1,2}(\.\d{1,3})?$/.test(normalised) ? Number(normalised) : Number.NaN
}

export async function updatePayrollSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const insurer = text(formData, 'payroll_insurer')
  const prefecture = text(formData, 'payroll_prefecture')
  const healthRate = percent(formData, 'payroll_health_rate_percent')
  const careRate = percent(formData, 'payroll_care_rate_percent')
  const healthEmployerRate = percent(formData, 'payroll_health_employer_rate_percent')
  const workersComp = percent(formData, 'payroll_workers_comp_rate_permille')
  if (workersComp !== null && Number.isNaN(workersComp)) {
    return failure('労災保険率を 1000 分の いくつ で入れてください（例: 3）。')
  }

  if (insurer === 'kyokai' && !isPrefecture(prefecture)) {
    return failure('協会けんぽの都道府県を選んでください。')
  }
  if (insurer === 'union') {
    if (healthRate === null || Number.isNaN(healthRate)) {
      return failure('健康保険組合の健康保険料率を % で入れてください（例: 9.2）。')
    }
    if (careRate === null || Number.isNaN(careRate)) {
      return failure('健康保険組合の介護保険料率を % で入れてください（例: 1.6）。')
    }
    if (healthEmployerRate !== null && (Number.isNaN(healthEmployerRate) || healthEmployerRate > healthRate)) {
      return failure('会社負担の健康保険料率は、健康保険料率（合計）以下の % で入れてください（折半なら空のまま）。')
    }
  }

  return saveSettings(
    {
      payroll_prefecture: insurer === 'kyokai' ? prefecture : null,
      payroll_health_rate_percent: insurer === 'union' ? healthRate : null,
      payroll_care_rate_percent: insurer === 'union' ? careRate : null,
      payroll_employment_business: text(formData, 'payroll_employment_business') ?? 'general',
      payroll_social_collection: text(formData, 'payroll_social_collection') ?? 'next_month',
      payroll_health_employer_rate_percent: insurer === 'union' ? healthEmployerRate : null,
      payroll_workers_comp_rate_permille: workersComp,
    },
    null,
    '給与計算の設定を保存しました。',
  )
}

/** 納期の特例と給与仕訳の勘定科目（2026-10-26） */
export async function updatePayrollFilingSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const accounts: Record<string, string> = {}
  for (const key of JOURNAL_ACCOUNT_KEYS) {
    const value = text(formData, `journal_${key}`)
    if (value === null) continue
    if (value.length > 40) return failure('勘定科目の名前は 40 文字までです。')
    // 既定と同じ名前は入れない（既定の名前を後で直したとき、そちらに合わせて変わるように）
    if (value !== DEFAULT_JOURNAL_ACCOUNTS[key]) accounts[key] = value
  }
  return saveSettings(
    {
      payroll_withholding_special_due: checkbox(formData, 'payroll_withholding_special_due'),
      payroll_resident_special_due: checkbox(formData, 'payroll_resident_special_due'),
      payroll_journal_accounts: accounts,
    },
    null,
    '納付と仕訳の設定を保存しました。',
  )
}

/**
 * 給与の振込元（全銀形式の振込データ。041）。すべて空にすると設定を消す。
 * 銀行名・支店名・依頼人名は半角カナにして保存する（振込データにそのまま入れるため）。
 */
export async function updatePayrollTransferSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const fields = [
    'requesterCode',
    'requesterName',
    'bankCode',
    'bankName',
    'branchCode',
    'branchName',
    'accountType',
    'accountNumber',
    'transferType',
  ] as const
  const raw = Object.fromEntries(fields.map((field) => [field, text(formData, `transfer_${field}`) ?? ''])) as Record<
    (typeof fields)[number],
    string
  >
  const filled = fields.filter((field) => field !== 'accountType' && field !== 'transferType' && raw[field] !== '')
  if (filled.length === 0) {
    return saveSettings({ payroll_transfer_source: null }, null, '振込元の設定を消しました。')
  }
  const normalized = normalizeSource(raw)
  if (!normalized.ok) {
    return failure(
      '振込元の入力を確かめてください。',
      Object.fromEntries(normalized.issues.map((issue) => [`transfer_${issue.field}`, issue.message])),
    )
  }
  return saveSettings(
    { payroll_transfer_source: { ...normalized.value } },
    null,
    '振込元を保存しました。給与明細 →「月ごと」から振込データを作れます。',
  )
}

// ---------------------------------------------------------------------------
// LINE 通知（026）
// ---------------------------------------------------------------------------

export async function updateLineSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const enabled = checkbox(formData, 'line_enabled')
  // 知らない値が設定に入り込まないよう、ドメイン層で一覧と突き合わせる
  const events = normaliseNotifyEvents(checkedValues(formData, 'line_notify_events'))
  const quota = integer(formData, 'line_monthly_quota')
  const addFriendUrl = text(formData, 'line_add_friend_url')
  const noticeHour = integer(formData, 'performance_daily_notice_hour')
  const loginEnabled = checkbox(formData, 'line_login_enabled')
  const liffId = text(formData, 'line_liff_id')

  // 出来事ごとの宛先。本人宛の出来事には欄を出していないので、ここにも入ってこない。
  // 1 人も選ばれていない出来事はキーごと落とす（空配列を残すと
  // 「指名したが全員外した」と「指名していない」の区別がつかなくなる）。
  const eventRecipients: Record<string, string[]> = {}
  for (const event of events) {
    const members = checkedValues(formData, `line_recipients_${event}`)
    if (members.length > 0) eventRecipients[event] = members
  }

  if (noticeHour !== null && (noticeHour < 0 || noticeHour > 23)) {
    return failure('お知らせの時刻は 0〜23 で選んでください。', {
      performance_daily_notice_hour: '0〜23 の範囲で選んでください',
    })
  }

  if (quota !== null && quota < 0) {
    return failure('上限は 0 以上で入力してください。', {
      line_monthly_quota: '0 以上の数で入力してください',
    })
  }

  return saveSettings(
    {
      line_enabled: enabled,
      line_notify_events: events,
      line_event_recipients: eventRecipients,
      ...(quota !== null ? { line_monthly_quota: quota } : {}),
      ...(noticeHour !== null ? { performance_daily_notice_hour: noticeHour } : {}),
      ...(addFriendUrl !== null ? { line_add_friend_url: addFriendUrl } : {}),
      line_login_enabled: loginEnabled,
      // 空欄で保存したら消す（作り直すときのため）
      line_liff_id: liffId ?? '',
    },
    null,
    enabled
      ? `LINE 通知を有効にしました。通知する出来事は ${events.length} 件です。`
      : 'LINE 通知を無効にしました。連携の情報は残っています。',
  )
}

// ---------------------------------------------------------------------------
// 認証
// ---------------------------------------------------------------------------

export async function updateAuthSettings(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const domains = list(formData, 'allowed_email_domains').map((domain) =>
    domain.toLowerCase().replace(/^@/, ''),
  )

  const invalid = domains.find((domain) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain))
  if (invalid !== undefined) {
    return failure('許可ドメインの形式が正しくありません。', {
      allowed_email_domains: `「${invalid}」はドメインとして認識できません（例: example.co.jp）。`,
    })
  }

  // ログインの方法（メールアドレス・LINE）はこの画面では切り替えない。
  // メールアドレスでのログインを止めると誰も入れなくなるため（ADR 0016）。
  return saveSettings(
    {
      allowed_email_domains: domains,
    },
    null,
    '認証の設定を保存しました。',
  )
}

// ---------------------------------------------------------------------------
// ファイル区分
// ---------------------------------------------------------------------------

/**
 * 取引先の区分 → 保存フォルダ名の対応。
 *
 * 「区分=フォルダ名」を 1 行ずつ入力する形式にしている。
 * 3 つ以上に増やせることが要件 6-7 の条件。
 */
export async function updateFileCategories(
  _previous: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const lines = list(formData, 'file_categories')
  const map: Record<string, string> = {}

  for (const line of lines) {
    const separator = line.indexOf('=')
    if (separator <= 0) {
      return failure('ファイル区分の形式が正しくありません。', {
        file_categories: `「${line}」は「区分=フォルダ名」の形式で入力してください（例: 売上=01_発行_売上）。`,
      })
    }

    const key = line.slice(0, separator).trim()
    const folder = line.slice(separator + 1).trim()

    if (key === '' || folder === '') {
      return failure('ファイル区分の形式が正しくありません。', {
        file_categories: `「${line}」の区分名かフォルダ名が空です。`,
      })
    }

    map[key] = folder
  }

  return saveSettings({ file_categories: map }, null, 'ファイル区分を保存しました。')
}
