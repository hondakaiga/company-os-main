'use client'

import { useActionState } from 'react'

import { ConfirmSubmit } from '@/components/confirm-submit'
import { applyYearEndAction, finalizeYearEndAction, reopenYearEndAction } from '@/modules/payroll/year-end-actions'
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
}: {
  action: (previous: ActionResult, formData: FormData) => Promise<ActionResult>
  memberId: string
  year: number
  label: string
  confirmLabel: string
  pendingLabel: string
  confirmation: string
  danger?: boolean
}) {
  const [state, formAction] = useActionState(action, IDLE)
  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
      <input type="hidden" name="year" value={year} />
      <Message state={state} />
      <ConfirmSubmit label={label} confirmLabel={confirmLabel} pendingLabel={pendingLabel} confirmation={confirmation} danger={danger} />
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
