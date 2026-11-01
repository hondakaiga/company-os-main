'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { ConfirmSubmit } from '@/components/confirm-submit'
import {
  createBankAccount,
  editBankAccount,
  makeDefaultBankAccount,
  removeBankAccount,
} from '@/modules/bank-accounts/actions'
import { ACCOUNT_TYPES, describeBankAccount } from '@/modules/bank-accounts/domain/bank-account'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

export interface BankAccountView {
  id: string
  label: string
  bankName: string
  bankBranch: string
  accountType: string
  accountNumber: string
  accountHolder: string
  isDefault: boolean
}

/**
 * 登録済みの振込先口座の一覧（編集・既定の切り替え・削除）。
 *
 * 【1 件ずつ別のフォームにする理由】
 *   1 つの大きなフォームにすると、1 件の入力を直したときに他の口座も
 *   まとめて保存されてしまう。どの口座を変えたのかが記録からも分からなくなる。
 *   口座ごとにフォームを分け、結果のメッセージもその口座の場所に出す。
 */
export function BankAccountList({ accounts }: { accounts: readonly BankAccountView[] }) {
  if (accounts.length === 0) {
    return (
      <p className="muted">
        まだ登録されていません。上の「振込先を追加する」から登録してください。
        1 件目は自動で既定の振込先になります。
      </p>
    )
  }

  return (
    <div className="stack">
      {accounts.map((account) => (
        <BankAccountCard key={account.id} account={account} deletable={accounts.length > 1} />
      ))}
    </div>
  )
}

function BankAccountCard({
  account,
  deletable,
}: {
  account: BankAccountView
  deletable: boolean
}) {
  const [editState, editAction] = useActionState(editBankAccount, IDLE)
  const [defaultState, defaultAction] = useActionState(makeDefaultBankAccount, IDLE)
  const [removeState, removeAction] = useActionState(removeBankAccount, IDLE)
  const [editing, setEditing] = useState(false)

  return (
    <section className="panel stack">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <h3 style={{ margin: 0 }}>
          {account.label}
          {account.isDefault && <span className="badge"> 既定</span>}
        </h3>
        <button type="button" className="button secondary" onClick={() => setEditing((value) => !value)}>
          {editing ? '編集をやめる' : '編集する'}
        </button>
      </div>

      <p className="muted" style={{ margin: 0 }}>
        {describeBankAccount(account)} ／ 口座名義 {account.accountHolder}
      </p>

      <Message result={editState} />
      <Message result={defaultState} />
      <Message result={removeState} />

      {editing && (
        <form data-action-status={editState.status} action={editAction} className="stack">
          <input type="hidden" name="bank_account_id" value={account.id} />

          <Fields account={account} fieldErrors={editState.fieldErrors} />

          <SaveButton />
          <p className="hint">
            すでに発行した請求書の振込先は、ここを直しても変わりません（発行時の内容が請求書に残ります）。
          </p>
        </form>
      )}

      <div className="button-row">
        {!account.isDefault && (
          <form data-action-status={defaultState.status} action={defaultAction}>
            <input type="hidden" name="bank_account_id" value={account.id} />
            <DefaultButton />
          </form>
        )}

        <form data-action-status={removeState.status} action={removeAction}>
          <input type="hidden" name="bank_account_id" value={account.id} />
          <ConfirmSubmit
            label="削除する"
            confirmLabel="削除する"
            pendingLabel="削除しています…"
            danger
            disabled={!deletable}
            confirmation={
              `「${account.label}」を一覧から外します。\n`
              + `${describeBankAccount(account)}\n\n`
              + 'これから作る請求書では選べなくなります。'
              + 'すでに発行した請求書の振込先は変わりません。'
            }
          />
        </form>
      </div>

      {!deletable && (
        <p className="hint">
          登録されている振込先が 1 件のため削除できません。振込先が無くなると請求書を発行できなくなります。
        </p>
      )}
    </section>
  )
}

function Fields({
  account,
  fieldErrors,
}: {
  account?: BankAccountView
  fieldErrors: ActionResult['fieldErrors']
}) {
  // id が重なると、ラベルを押したときに別の口座の入力欄へ移動してしまう
  const prefix = account === undefined ? 'new' : account.id

  return (
    <>
      <div className="field">
        <label htmlFor={`${prefix}-label`}>
          口座の名前 <span className="required">※必須</span>
        </label>
        <input
          id={`${prefix}-label`}
          name="label"
          type="text"
          defaultValue={account?.label ?? ''}
          placeholder="メイン口座"
          required
        />
        <p className="hint">請求書を作るときに選ぶための名前です。PDF には印字されません。</p>
        <FieldError message={fieldErrors?.['label']} />
      </div>

      <div className="field">
        <label htmlFor={`${prefix}-bank_name`}>
          銀行名 <span className="required">※必須</span>
        </label>
        <input id={`${prefix}-bank_name`} name="bank_name" type="text" defaultValue={account?.bankName ?? ''} required />
        <FieldError message={fieldErrors?.['bank_name']} />
      </div>

      <div className="field">
        <label htmlFor={`${prefix}-bank_branch`}>
          支店名 <span className="required">※必須</span>
        </label>
        <input
          id={`${prefix}-bank_branch`}
          name="bank_branch"
          type="text"
          defaultValue={account?.bankBranch ?? ''}
          required
        />
        <FieldError message={fieldErrors?.['bank_branch']} />
      </div>

      <div className="field">
        <label htmlFor={`${prefix}-account_type`}>
          口座種別 <span className="required">※必須</span>
        </label>
        <select
          id={`${prefix}-account_type`}
          name="account_type"
          defaultValue={account?.accountType ?? 'ordinary'}
        >
          {ACCOUNT_TYPES.map((type) => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
        <FieldError message={fieldErrors?.['account_type']} />
      </div>

      <div className="field">
        <label htmlFor={`${prefix}-account_number`}>
          口座番号 <span className="required">※必須</span>
        </label>
        <input
          id={`${prefix}-account_number`}
          name="account_number"
          type="text"
          inputMode="numeric"
          defaultValue={account?.accountNumber ?? ''}
          required
        />
        <p className="hint">数字だけで保存します。ハイフンや全角で入力しても自動で直します。</p>
        <FieldError message={fieldErrors?.['account_number']} />
      </div>

      <div className="field">
        <label htmlFor={`${prefix}-account_holder`}>
          口座名義 <span className="required">※必須</span>
        </label>
        <input
          id={`${prefix}-account_holder`}
          name="account_holder"
          type="text"
          defaultValue={account?.accountHolder ?? ''}
          required
        />
        <p className="hint">通帳のとおりに入力してください（カナ・記号もそのまま印字されます）。</p>
        <FieldError message={fieldErrors?.['account_holder']} />
      </div>
    </>
  )
}

function FieldError({ message }: { message?: string }) {
  if (message === undefined) return null
  return <p className="hint warning">{message}</p>
}

function Message({ result }: { result: ActionResult }) {
  if (result.status === 'idle' || result.message === undefined) return null
  return (
    <p className={result.status === 'error' ? 'notice error' : 'notice success'} role="status">
      {result.message}
    </p>
  )
}

function SaveButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : 'この口座を保存する'}
    </button>
  )
}

function DefaultButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '変更しています…' : '既定にする'}
    </button>
  )
}

/** 追加フォーム（入力欄は編集と同じものを使う）。 */
export function NewBankAccountForm() {
  const [state, action] = useActionState(createBankAccount, IDLE)

  return (
    <form data-action-status={state.status} action={action} className="stack">
      <Message result={state} />
      <Fields fieldErrors={state.fieldErrors} />
      <AddButton />
    </form>
  )
}

function AddButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '追加しています…' : '追加する'}
    </button>
  )
}
