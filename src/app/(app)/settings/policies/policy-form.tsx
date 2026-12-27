'use client'

import { useActionState, useState, useTransition } from 'react'

import { ConfirmSubmit } from '@/components/confirm-submit'
import {
  deleteCompanyPolicyAction,
  preparePolicyUpload,
  saveCompanyPolicyAction,
} from '@/modules/policies/actions'
import {
  POLICY_DESCRIPTION_MAX,
  POLICY_FILE_MAX_BYTES,
  POLICY_TITLE_MAX,
  type PolicyVisibility,
} from '@/modules/policies/domain/policy'
import { IDLE } from '@/modules/shared/action-result'

interface MemberOption {
  id: string
  name: string
}

interface Initial {
  id: string
  title: string
  description: string
  visibility: PolicyVisibility
  viewerIds: string[]
  fileLabel: string
}

/**
 * 社内規定の登録・変更（オーナーだけ）。
 * PDF を選んでいるときは、先に署名付き URL へ直接置いてから（Vercel の 4.5MB の上限を避けるため）、
 * 置いた場所を付けて保存する。
 */
export function PolicyForm({ members, initial }: { members: MemberOption[]; initial: Initial | null }) {
  const [state, formAction] = useActionState(saveCompanyPolicyAction, IDLE)
  const [visibility, setVisibility] = useState<PolicyVisibility>(initial?.visibility ?? 'all')
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [pending, startTransition] = useTransition()

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setUploadError(null)
    const form = event.currentTarget
    const formData = new FormData(form)
    const file = formData.get('file')
    formData.delete('file')

    if (file instanceof File && file.size > 0) {
      if (file.size > POLICY_FILE_MAX_BYTES) {
        setUploadError('PDF は 25MB までです。')
        return
      }
      if (file.type !== '' && file.type !== 'application/pdf') {
        setUploadError('PDF を選んでください。')
        return
      }
      setUploading(true)
      try {
        const prepared = await preparePolicyUpload()
        if (!prepared.ok) {
          setUploadError(prepared.message)
          return
        }
        const response = await fetch(prepared.uploadUrl, {
          method: 'PUT',
          headers: { 'content-type': 'application/pdf' },
          body: file,
        })
        if (!response.ok) {
          setUploadError('PDF を送れませんでした。通信の良いところで、もう一度お試しください。')
          return
        }
        formData.set('file_path', prepared.path)
        formData.set('file_name', file.name)
      } catch {
        setUploadError('PDF を送れませんでした。通信の良いところで、もう一度お試しください。')
        return
      } finally {
        setUploading(false)
      }
    }

    startTransition(() => formAction(formData))
  }

  const busy = uploading || pending
  const fieldError = (name: string) => (state.status === 'error' ? state.fieldErrors?.[name] : undefined)

  return (
    <form onSubmit={onSubmit} className="stack" data-action-status={state.status}>
      {initial !== null && <input type="hidden" name="policy_id" value={initial.id} />}
      {state.status === 'error' && (
        <p className="notice error" role="alert">
          {state.message}
        </p>
      )}
      {uploadError !== null && (
        <p className="notice error" role="alert">
          {uploadError}
        </p>
      )}

      <div className="field">
        <label htmlFor="policy-title">名前（必須）</label>
        <input id="policy-title" name="title" required maxLength={POLICY_TITLE_MAX} defaultValue={initial?.title ?? ''} placeholder="例: 就業規則、社宅規定" />
        {fieldError('title') !== undefined && <p className="policy-field-error">{fieldError('title')}</p>}
      </div>

      <div className="field">
        <label htmlFor="policy-description">説明</label>
        <textarea id="policy-description" name="description" rows={2} maxLength={POLICY_DESCRIPTION_MAX} defaultValue={initial?.description ?? ''} placeholder="例: 2027 年 4 月 1 日から" />
        <p className="hint">{POLICY_DESCRIPTION_MAX} 文字まで。一覧に出ます。</p>
      </div>

      <div className="field">
        <label htmlFor="policy-file">PDF{initial === null ? '（必須）' : ''}</label>
        {initial !== null && <p className="hint">いまの PDF: {initial.fileLabel}。差し替えるときだけ選んでください（前の PDF は残りません）。</p>}
        <input id="policy-file" name="file" type="file" accept="application/pdf,.pdf" required={initial === null} />
        <p className="hint">PDF だけ。25MB まで。</p>
        {fieldError('file') !== undefined && <p className="policy-field-error">{fieldError('file')}</p>}
      </div>

      <fieldset className="field policy-fieldset">
        <legend>見られる人</legend>
        <label className="policy-choice">
          <input type="radio" name="visibility" value="all" checked={visibility === 'all'} onChange={() => setVisibility('all')} />
          全員
        </label>
        <label className="policy-choice">
          <input type="radio" name="visibility" value="selected" checked={visibility === 'selected'} onChange={() => setVisibility('selected')} />
          選んだ人だけ（オーナーはいつでも見られます）
        </label>
        {visibility === 'selected' && (
          <div className="policy-viewers">
            {members.map((member) => (
              <label key={member.id} className="policy-choice">
                <input type="checkbox" name="viewer_ids" value={member.id} defaultChecked={initial?.viewerIds.includes(member.id) ?? false} />
                {member.name}
              </label>
            ))}
          </div>
        )}
        {fieldError('viewers') !== undefined && <p className="policy-field-error">{fieldError('viewers')}</p>}
      </fieldset>

      <button type="submit" className="button" disabled={busy}>
        {uploading ? 'PDF を送っています…' : pending ? '保存しています…' : initial === null ? '登録する' : '保存する'}
      </button>
    </form>
  )
}

export function PolicyDeleteForm({ policyId }: { policyId: string }) {
  const [state, formAction] = useActionState(deleteCompanyPolicyAction, IDLE)
  return (
    <form action={formAction} data-action-status={state.status}>
      <input type="hidden" name="policy_id" value={policyId} />
      {state.status === 'error' && <p className="notice error">{state.message}</p>}
      <ConfirmSubmit
        label="この規定を消す"
        confirmLabel="消す"
        pendingLabel="消しています…"
        confirmation="この規定を消します。だれも見られなくなります。元に戻せません。"
        danger
        secondary
      />
    </form>
  )
}
