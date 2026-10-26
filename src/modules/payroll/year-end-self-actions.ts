'use server'

/**
 * 本人の年末調整の申告と、源泉徴収票の電子交付への同意（041・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】「どちらも対応できるように」
 *   社員が自分の画面から申告を出す形と、紙の申告書を管理者が写す形の両方を使えるようにする。
 *   会社設定（給与 → 年末調整の申告を社員の画面から受け付ける）がオンのときだけ使える。
 *
 * 本人のセッションで書く。本人以外の申告は RLS で読めず、書けない。
 * 申告の中身は管理者の入力と同じ形（declarationSchema）で検査する。
 * 過不足を入れる月・退職者の扱い・摘要は会社が決めるので、本人の申告では既定のままにする。
 */

import { revalidatePath } from 'next/cache'

import { recordAudit } from '@/modules/audit/record'
import { requireMember, type AuthContext } from '@/modules/auth/context'
import { todayInJst, yearMonthOfDate } from '@/modules/shared/domain/month'
import { failure, success, type ActionResult } from '@/modules/shared/action-result'
import { integer, text } from '@/modules/shared/form-data'

import { declarationSchema, defaultYearEndYear } from './domain/year-end'
import { saveOwnSubmission, setOwnConsent } from './year-end-self-service'

const PATH = '/payslips/my-year-end'

function guard(context: AuthContext, year: number | null): ActionResult | null {
  if (!context.settings.payslip_enabled || !context.settings.payroll_year_end_self_service) {
    return failure('この会社では、年末調整の申告を画面から受け付けていません。会社の担当者に紙の申告書を出してください。')
  }
  if (year === null || year !== defaultYearEndYear(yearMonthOfDate(todayInJst()))) {
    return failure('申告できる年ではありません。画面を開き直してください。')
  }
  return null
}

export async function saveOwnYearEndAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  const year = integer(formData, 'year')
  const blocked = guard(context, year)
  if (blocked !== null) return blocked

  let raw: unknown
  try {
    raw = JSON.parse(text(formData, 'declaration') ?? '{}')
  } catch {
    return failure('申告内容を読めませんでした。画面を開き直してください。')
  }
  const parsed = declarationSchema.safeParse(raw)
  if (!parsed.success) {
    return failure('入力を確かめてください（家族や前の勤務先の欄に、空の氏名・生年月日・名前がないか）。')
  }
  const submit = text(formData, 'intent') === 'submit'
  const declaration = { ...parsed.data, applyMonth: 12, retireeAdjust: false, note: '' }

  const saved = await saveOwnSubmission({
    organizationId: context.organizationId,
    userId: context.userId,
    memberId: context.memberId,
    year: year!,
    declaration,
    submit,
  })
  if (saved === 'accepted') {
    return failure('会社が申告を取り込み済みのため、直せません。直したいところがあれば、会社の担当者に伝えてください。')
  }

  // 申告の中身は個人の情報なので、監査ログには年だけを残す
  await recordAudit(context, {
    action: submit ? 'year_end.submitted' : 'year_end.submission_saved',
    targetType: 'organization_member',
    targetId: context.memberId,
    after: { year },
  })
  revalidatePath(PATH)
  revalidatePath('/payslips')
  revalidatePath('/payslips/year-end')
  revalidatePath(`/payslips/year-end/${context.memberId}`)
  return success(
    submit
      ? '会社に出しました。会社が取り込むまでは、直して出し直せます。'
      : '下書きを保存しました。まだ会社には出していません。入れ終わったら「会社に出す」を押してください。',
  )
}

export async function setYearEndConsentAction(_previous: ActionResult, formData: FormData): Promise<ActionResult> {
  const context = await requireMember()
  const year = integer(formData, 'year')
  const blocked = guard(context, year)
  if (blocked !== null) return blocked

  const consent = text(formData, 'consent') === 'yes'
  await setOwnConsent({
    organizationId: context.organizationId,
    userId: context.userId,
    memberId: context.memberId,
    year: year!,
    consent,
  })
  await recordAudit(context, {
    action: 'year_end.consent_changed',
    targetType: 'organization_member',
    targetId: context.memberId,
    after: { year, consent },
  })
  revalidatePath(PATH)
  revalidatePath(`/payslips/year-end/${context.memberId}`)
  return success(
    consent
      ? '同意しました。源泉徴収票は、会社が出すとこの画面（給与明細）で受け取れます。'
      : '同意をやめました。源泉徴収票は紙で受け取ります。',
  )
}
