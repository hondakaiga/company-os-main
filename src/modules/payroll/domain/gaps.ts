/**
 * 個人の給与の設定で、まだ入っていないもの（純粋関数。2026-10-27・ADR 0027）。
 *
 * 【利用者の指示 2026-10-27】改善の提案「人ごとに、何が足りないかが一覧で分からない」→「実装してください」
 *
 *   needed（計算・振込に要る）   … 入っていないと、控除の計算が違う・振込データが作れない
 *   document（書類に載せる）     … 源泉徴収票・給与支払報告書・住民税の納付一覧に載せる欄
 */

import type { PayrollProfile } from './calculate'

export interface ProfileGap {
  label: string
  level: 'needed' | 'document'
}

export function profileGaps(
  profile: PayrollProfile | null,
  context: { hasPayee: boolean; transferEnabled: boolean },
): ProfileGap[] {
  if (profile === null || profile.employmentType === null) {
    return [{ label: '雇用か業務委託か', level: 'needed' }]
  }
  const gaps: ProfileGap[] = []
  if (context.transferEnabled && !context.hasPayee) gaps.push({ label: '振込先', level: 'needed' })
  if (profile.employmentType === 'contractor') {
    if (profile.address === null) gaps.push({ label: '住所', level: 'document' })
    return gaps
  }
  if (profile.birthDate === null) gaps.push({ label: '生年月日', level: 'needed' })
  if (profile.socialInsurance && profile.standardMonthly === null && profile.standardHistory.length === 0) {
    gaps.push({ label: '標準報酬月額', level: 'needed' })
  }
  const hasResidentTax =
    profile.residentTaxMonthly > 0 || profile.residentTaxJune > 0 || Object.keys(profile.residentTaxTable).length > 0
  if (hasResidentTax && profile.residentCity === null) gaps.push({ label: '住民税の納付先', level: 'document' })
  if (profile.nameKana === null) gaps.push({ label: 'フリガナ', level: 'document' })
  if (profile.address === null) gaps.push({ label: '住所', level: 'document' })
  if (profile.hiredOn === null) gaps.push({ label: '入社日', level: 'document' })
  return gaps
}
