/**
 * 監査ログの記録（要件 10-1）。
 *
 * 【記録漏れを構造的に防ぐ】
 *   監査ログの書き込み経路をこの 1 ファイルに集約する。
 *   authenticated には audit_logs への INSERT 権限を与えていないため、
 *   ここ以外から記録することはできない。
 *
 * 【必ず記録する操作】
 *   請求書の送信 / 予約承認 / 破棄
 *   経費の承認 / 差戻し / 却下
 *   精算の実行
 *   組織設定の変更
 *   メンバーの追加・削除・ロール変更
 */

import 'server-only'

import { headers } from 'next/headers'

import { createAdminClient } from '@/lib/supabase/admin'
import type { Json } from '@/lib/supabase/database.types'
import type { AuthContext } from '@/modules/auth/context'

/**
 * 記録する操作。文字列リテラルで固定し、typo で記録が散らばるのを防ぐ。
 * 新しい操作を追加するときは、必ずここに定義を足す。
 */
export const AUDIT_ACTIONS = [
  // 会社ごとの役職（043・ADR 0030）。誰がいつ、どの役職に何を許したかを追えるようにする
  'role.created',
  'role.updated',
  'member.role_assigned',
  'invoice.created',
  'invoice.updated',
  'invoice.approved',
  'invoice.scheduled',
  'invoice.sent',
  'invoice.send_failed',
  'invoice.discarded',
  // 入金の記録と取り消し。お金が入ったという記録そのものなので、
  // 誰がいつ記録し、いつ取り消したかを必ず追えるようにする（022）
  'invoice.payment_recorded',
  'invoice.payment_voided',
  'expense.submitted',
  // 下書き・差戻しの経費を本人が直した。差戻し後に金額を変えた場合などを追えるようにする
  'expense.updated',
  // 承認待ちの経費の勘定科目を、承認する人が直した（2026-12-03）。before / after に科目の ID と名前
  'expense.category_changed',
  'expense.approved',
  'expense.returned',
  'expense.rejected',
  // 交通費を 1 か月ぶんまとめて保存した（024）。
  // 下書き保存は申請ではないが、誰がいつ何日ぶん入れたかは追えるようにする
  'expense.transport_saved',
  'settlement.executed',
  'settlement.reversed',
  // 給与明細／支払明細書（025）。個人の収入の記録そのものなので、
  // 誰がいつ作り、誰に送ったかを必ず追えるようにする
  'payslip.created',
  'payslip.updated',
  'payslip.sent',
  'payslip.send_failed',
  'payslip.discarded',
  // 送った給与明細・賞与明細の訂正版を作った（038）。元の明細は書き換えない
  'payslip.correction_started',
  // 送った明細の PDF をまとめて ZIP で持ち出した（031・税理士に渡す用）
  'payslip.archive_downloaded',
  // 賃金台帳・源泉徴収簿・給与仕訳・納付一覧を持ち出した（2026-10-26）
  'payroll.ledger_downloaded',
  // 年末調整の申告内容を保存した・確定した・確定を取り消した（040）
  'year_end.saved',
  'year_end.finalized',
  'year_end.reopened',
  // 本人が年末調整の申告を保存した・会社に出した・電子交付への同意を変えた（041）
  'year_end.submission_saved',
  'year_end.submitted',
  'year_end.consent_changed',
  // 管理者が本人の申告を取り込んだ・差し戻した（041）
  'year_end.submission_imported',
  'year_end.submission_returned',
  // 源泉徴収票を本人の画面に交付した（041。電子交付）
  'payroll.withholding_slip_delivered',
  // 給与の振込データ（全銀形式）を作って持ち出した（041）
  'payroll.transfer_file_downloaded',
  // 個人の給与計算の設定（標準報酬月額・扶養・住民税など）を変えた（031）
  'payroll_profile.updated',
  'received_invoice.received',
  'received_invoice.confirmed',
  'received_invoice.paid',
  'received_invoice.updated',
  'received_invoice.unconfirmed',
  // 請求書ではないメールを一覧から外した／戻した（行は消さない）
  'received_invoice.dismissed',
  'received_invoice.restored',
  // 添付のないメールが届いたが、請求書ではないため取り込まなかった
  'received_invoice.ignored',
  'organization.settings_changed',
  'expense_category.created',
  'expense_category.updated',
  'partner.created',
  'partner.updated',
  // 振込先口座。どの口座で請求したかは取引の記録なので、口座の変更も追えるようにする
  'bank_account.created',
  'bank_account.updated',
  'bank_account.deleted',
  'bank_account.default_changed',
  'member.added',
  'member.removed',
  'member.role_changed',
  // 表示名は経費・実績・給与明細の画面や CSV に出る名前なので、変えた記録を残す
  'member.display_name_changed',
  // 外部連携の ON/OFF は保存先そのものを変える。
  // 「いつから Drive に入り始めたか」を後から追えるようにする。
  'integration.updated',
  'integration.synced',
  // 実績。
  // performance.updated は代理修正と過去日の修正を追うために必須。
  // 実績は請求書ほど強く凍結していない（当日は本人が直せる）ので、
  // 緩めた分をログで補う。
  'performance.submitted',
  'performance.updated',
  'performance.deleted',
  // マスタの名称変更は過去の実績の見え方を変えるため記録する
  'performance_site.created',
  'performance_site.updated',
  'performance_site.deactivated',
  // マスタの削除（029）。過去の実績の明細も消えるため、何件消えたかを残す
  'performance_site.deleted',
  // 現場ごとの週の区切りを直した（042・ADR 0029）。週次の数字が過去にさかのぼって変わるので記録する
  'performance_site_week.changed',
  // uses_* の変更は入力欄の増減になる
  'performance_carrier.created',
  'performance_carrier.updated',
  'performance_carrier.deactivated',
  'performance_carrier.deleted',
  // 実績の事業（032）
  'performance_business.created',
  'performance_business.updated',
  'performance_business.deleted',
  // 「この人は提出対象外」という判断の記録。
  // 後から「なぜ未提出に出ていなかったのか」を追えるようにする。
  'performance_submission.changed',
  // 「この人のこの日だけ対象外にした」という判断の記録。
  // 事後に外せる以上、誰がいつ外したのかは必ず残す必要がある。
  'performance_submission.exception_changed',
  // シフト表から 1 か月ぶんの出勤予定をまとめて入れた（049・ADR 0035）。after に月・人数・出勤日数
  'performance_schedule.imported',
  // シフト表のスプレッドシートを登録した・連携をやめた（051・ADR 0038）。after に ID・シート名の決まり・記号
  'performance_shift_sheet.updated',
  // 承認した希望休をシフト表のスプレッドシートに書き込んだ（051）。after に結果（written / conflict / failed）と書いた場所
  'leave_request.sheet_synced',
  // LINE でログインした（ADR 0014）。Google 以外の入口から入ったことを後から追えるようにする。
  // after.via に入口（web: ログイン画面のボタン / liff: LINE の中）を残す
  'auth.line_login',
  // メールアドレスとコードでのログイン（ADR 0016）。
  // 送信と入力の記録は、送りすぎと総当たりを止めるための回数の数え元も兼ねる。
  // どれも対象はメンバー（target_id = organization_members.id）
  'auth.email_code_sent',
  'auth.email_code_attempt',
  'auth.email_login',
  // LINE の中で開くための LIFF アプリを作った。入口そのものを増やす操作なので記録する
  'line.liff_created',
  // LINE ログインで確かめた LINE を、本人の通知先としてつないだ（ADR 0028）。LINE でのログインの入口にもなるので記録する。
  // after.via に入口（web: 「LINE で連携する」・LINE でログイン / liff: LINE の中）を残す
  'line.linked',
] as const

export type AuditAction = (typeof AUDIT_ACTIONS)[number]

export interface AuditInput {
  action: AuditAction
  targetType: string
  targetId?: string | null
  before?: unknown
  after?: unknown
}

/**
 * 監査ログを 1 件記録する。
 *
 * 【失敗しても業務処理を止めない】
 *   監査ログの記録に失敗しても、既に完了した業務処理は巻き戻せない。
 *   例外を投げると「請求書は送信されたのにエラー画面が出る」状態になり、
 *   利用者が二重送信を試みる原因になる。
 *   そのため、ここでは失敗をログに出すだけにとどめる。
 *
 *   逆に「記録が必須で、失敗したら操作を中止すべき」場合は、
 *   業務処理と同じトランザクションに含めること（精算・請求書送信）。
 */
export async function recordAudit(context: AuthContext, input: AuditInput): Promise<void> {
  try {
    const requestHeaders = await headers()
    const supabase = createAdminClient()

    const { error } = await supabase.from('audit_logs').insert({
      organization_id: context.organizationId,
      actor_user_id: context.userId,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId ?? null,
      before: toJson(input.before),
      after: toJson(input.after),
      ip: clientIp(requestHeaders),
      user_agent: requestHeaders.get('user-agent'),
    })

    if (error) {
      console.error('[audit] 監査ログの記録に失敗しました', {
        action: input.action,
        targetId: input.targetId,
        message: error.message,
      })
    }
  } catch (cause) {
    console.error('[audit] 監査ログの記録に失敗しました', cause)
  }
}

/**
 * 利用者のいない処理（予約送信の Cron・受領メールの Webhook）の監査ログ。
 *
 * 実行者は null とし、user_agent に処理の種類を残す。
 * 「誰も操作していないのに送信された」ように見えないよう、
 * 予約を承認した人は after に含めて記録すること。
 */
export async function recordSystemAudit(
  organizationId: string,
  source: 'cron' | 'webhook',
  input: AuditInput,
): Promise<void> {
  try {
    const supabase = createAdminClient()

    const { error } = await supabase.from('audit_logs').insert({
      organization_id: organizationId,
      actor_user_id: null,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId ?? null,
      before: toJson(input.before),
      after: toJson(input.after),
      ip: null,
      user_agent: `system:${source}`,
    })

    if (error) {
      console.error('[audit] 監査ログの記録に失敗しました', {
        action: input.action,
        targetId: input.targetId,
        message: error.message,
      })
    }
  } catch (cause) {
    console.error('[audit] 監査ログの記録に失敗しました', cause)
  }
}

/**
 * ログインの監査ログ（ADR 0014）。
 *
 * ログインの処理中はまだ AuthContext が無い（セッションを作った同じリクエストでは
 * Cookie が読み直されない）ため、組織とユーザーを直接受け取る。
 * ログイン前の操作（メールのコードを送る・入れる）は誰が操作したか分からないため、userId は null。
 * IP と端末の情報は通常の操作と同じく残す。
 *
 * 記録できたかを返す。メールのコードの回数制限はこの記録で数えるため、
 * 記録できなかったときは呼び出し側が処理を止める（記録できないまま送らない・照合しない）。
 */
export async function recordLoginAudit(
  organizationId: string,
  userId: string | null,
  input: AuditInput,
): Promise<boolean> {
  try {
    const requestHeaders = await headers()
    const supabase = createAdminClient()

    const { error } = await supabase.from('audit_logs').insert({
      organization_id: organizationId,
      actor_user_id: userId,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId ?? null,
      before: toJson(input.before),
      after: toJson(input.after),
      ip: clientIp(requestHeaders),
      user_agent: requestHeaders.get('user-agent'),
    })

    if (error) {
      console.error('[audit] 監査ログの記録に失敗しました', {
        action: input.action,
        targetId: input.targetId,
        message: error.message,
      })
      return false
    }
    return true
  } catch (cause) {
    console.error('[audit] 監査ログの記録に失敗しました', cause)
    return false
  }
}

/**
 * 監査ログに保存できる形へ変換する。
 *
 * Date や undefined、循環参照を含む値をそのまま渡しても記録が壊れないよう、
 * JSON へ一度通してから保存する。変換できない値は null にする。
 */
function toJson(value: unknown): Json | null {
  if (value === undefined || value === null) return null
  try {
    return JSON.parse(JSON.stringify(value)) as Json
  } catch {
    return null
  }
}

function clientIp(requestHeaders: Headers): string | null {
  // Vercel は x-forwarded-for に「クライアント, プロキシ1, プロキシ2」の順で入れる
  const forwarded = requestHeaders.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return requestHeaders.get('x-real-ip')
}
