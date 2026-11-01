'use client'

import { useActionState } from 'react'

import { ConfirmSubmit } from '@/components/confirm-submit'
import {
  applyYearEndAction,
  deliverWithholdingSlipAction,
  finalizeYearEndAction,
  importSubmissionAction,
  reopenYearEndAction,
  returnSubmissionAction,
} from '@/modules/payroll/year-end-actions'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

function Message({ state }: { state: ActionResult }) {
  if (state.status === 'idle' || state.message === undefined) return null
  return (
    <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
      {state.message}
    </p>
  )
}

function ActionForm({
  action,
  memberId,
  year,
  label,
  confirmLabel,
  pendingLabel,
  confirmation,
  danger = false,
  secondary = false,
}: {
  action: (previous: ActionResult, formData: FormData) => Promise<ActionResult>
  memberId: string
  year: number
  label: string
  confirmLabel: string
  pendingLabel: string
  confirmation: string
  danger?: boolean
  secondary?: boolean
}) {
  const [state, formAction] = useActionState(action, IDLE)
  return (
    <form data-action-status={state.status} action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
      <input type="hidden" name="year" value={year} />
      <Message state={state} />
      <ConfirmSubmit label={label} confirmLabel={confirmLabel} pendingLabel={pendingLabel} confirmation={confirmation} danger={danger} secondary={secondary} />
    </form>
  )
}

export function FinalizeButton({ memberId, year, summary }: { memberId: string; year: number; summary: string }) {
  return (
    <ActionForm
      action={finalizeYearEndAction}
      memberId={memberId}
      year={year}
      label="この内容で確定する"
      confirmLabel="確定する"
      pendingLabel="確定しています…"
      confirmation={`${summary}\n確定すると、源泉徴収票にこの結果が載ります。申告書と証明書類を見比べてから確定してください。`}
    />
  )
}

export function ReopenButton({ memberId, year }: { memberId: string; year: number }) {
  return (
    <ActionForm
      action={reopenYearEndAction}
      memberId={memberId}
      year={year}
      label="確定を取り消す"
      confirmLabel="取り消す"
      pendingLabel="取り消しています…"
      confirmation="確定を取り消して、申告内容を直せるようにします。給与明細書に入れた年末調整の行は、確定し直してから入れ直してください。"
      danger
    />
  )
}

export function ApplyButton({ memberId, year, month, line }: { memberId: string; year: number; month: number; line: string }) {
  return (
    <ActionForm
      action={applyYearEndAction}
      memberId={memberId}
      year={year}
      label={`${month}月の給与明細書に入れる`}
      confirmLabel="入れる"
      pendingLabel="入れています…"
      confirmation={`${year}年${month}月に支払日がある給与明細書（まだ送っていないもの）に、${line}を入れます。すでに入っている年末調整の行は置き換えます。`}
    />
  )
}

export function ImportSubmissionButton({ memberId, year, replaces }: { memberId: string; year: number; replaces: boolean }) {
  return (
    <ActionForm
      action={importSubmissionAction}
      memberId={memberId}
      year={year}
      label="本人の申告を取り込む"
      confirmLabel="取り込む"
      pendingLabel="取り込んでいます…"
      confirmation={
        replaces
          ? '下の申告内容を、本人が出した内容で置き換えます（過不足を入れる月と摘要は、いまの内容を残します）。\n取り込むと、本人は直せなくなります。'
          : '本人が出した内容を、下の申告内容に入れます。\n取り込むと、本人は直せなくなります。'
      }
    />
  )
}

export function ReturnSubmissionButton({ memberId, year }: { memberId: string; year: number }) {
  return (
    <ActionForm
      action={returnSubmissionAction}
      memberId={memberId}
      year={year}
      label="本人に差し戻す"
      secondary
      confirmLabel="差し戻す"
      pendingLabel="差し戻しています…"
      confirmation={'本人がもう一度直して出せるようにします。直してほしいところは、本人に直接伝えてください。\n取り込んだ申告内容は消えません。'}
    />
  )
}

export function DeliverSlipButton({ memberId, year, redeliver }: { memberId: string; year: number; redeliver: boolean }) {
  return (
    <ActionForm
      action={deliverWithholdingSlipAction}
      memberId={memberId}
      year={year}
      label={redeliver ? '作り直して本人の画面に出し直す' : '本人の画面に交付する'}
      confirmLabel="交付する"
      pendingLabel="交付しています…"
      confirmation={
        redeliver
          ? 'いまの内容で源泉徴収票を作り直し、本人の画面の源泉徴収票を新しい方に差し替えます（前の分は記録として残ります）。'
          : 'いまの内容で源泉徴収票を作り、本人の「給与明細」の画面で開けるようにします（本人は電子交付に承諾済み）。本人から紙を求められたときは、PDF を印刷して渡してください。'
      }
    />
  )
}
