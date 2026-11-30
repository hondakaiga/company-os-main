'use client'

/**
 * メンバー 1 人ぶんのカード。
 *
 * 【なぜ表ではなくカードか】
 *   1 行に「表示名の入力・ロールの選択・ロール変更・停止」の 4 つの操作が並ぶと、
 *   PC でも幅が足りずにボタンが折り返し、スマホでは横に滑らせないと押せない。
 *   1 人を 1 枚のカードにして、上から「誰か → 表示名 → ロール → 操作」の順に並べる。
 *   PC では横に 2〜3 枚並び、スマホでは 1 枚ずつ縦に並ぶ。
 *
 * 【ロールの選択欄と「ロール変更」ボタンの段を分ける】
 *   選択欄は form 属性でロール変更のフォームにつなぐ。
 *   こうするとボタンだけを最下段にまとめられ、「ロール変更」と「停止する」が横に並ぶ。
 *
 * 【停止は確認してから】
 *   停止すると本人はすぐにログインできなくなる。誤って押しても戻せるが、
 *   その間に本人が締め出されるため、画面内で確認してから実行する。
 */

import { useActionState, useId } from 'react'
import { useFormStatus } from 'react-dom'

import { ConfirmSubmit } from '@/components/confirm-submit'
import {
  changeMemberDisplayName,
  changeMemberRole,
  setMemberActive,
} from '@/modules/members/actions'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'
import { ROLE_LABELS } from '@/modules/auth/domain/roles'

export interface MemberCardProps {
  id: string
  email: string
  displayName: string | null
  /** よみがな（あいうえお順に並べるため。044） */
  displayNameKana: string | null
  /** 選択欄の値（ロール、または役職の custom:<番号>） */
  role: string
  /** カードの札に出す名前（役職があれば役職の名前） */
  roleLabel: string
  isActive: boolean
  hasSignedIn: boolean
  isSelf: boolean
  /** group が付いたもの（役職）は、選択欄の中で見出しの下にまとめる */
  roleOptions: ReadonlyArray<{ value: string; label: string; group?: string }>
}

const ROLE_SHORT: Record<string, string> = ROLE_LABELS

export function MemberCard(props: MemberCardProps) {
  const [nameState, nameAction] = useActionState(changeMemberDisplayName, IDLE)
  const [roleState, roleAction] = useActionState(changeMemberRole, IDLE)
  const [activeState, activeAction] = useActionState(setMemberActive, IDLE)
  const roleFormId = useId()
  const nameId = useId()
  const roleId = useId()

  const title = props.displayName ?? props.email
  const baseOptions = props.roleOptions.filter((option) => option.group === undefined)
  const customOptions = props.roleOptions.filter((option) => option.group !== undefined)
  const hasCustomRoles = customOptions.length > 0
  // 今の値が選択肢に無い（役職の無いメンバー・使わなくなった役職）ときは「選んでください」を出す。
  // 出さないと、先頭の選択肢（オーナー）が選ばれて見え、そのまま「変更」を押すとオーナーになってしまう
  const currentListed = props.roleOptions.some((option) => option.value === props.role)
  const status = !props.isActive
    ? { label: '停止中', tone: 'muted' }
    : props.hasSignedIn
      ? { label: '利用中', tone: 'ok' }
      : { label: '招待済み・未ログイン', tone: 'wait' }

  return (
    <article className={props.isActive ? 'member-card' : 'member-card is-stopped'}>
      <header className="member-card-head">
        <div className="member-card-who">
          <strong className="member-card-name">
            {title}
            {props.isSelf && <span className="member-card-self">（自分）</span>}
          </strong>
          {props.displayName !== null && <span className="member-card-email">{props.email}</span>}
        </div>
        <div className="member-card-badges">
          <span className="badge">{props.roleLabel}</span>
          <span className={`badge member-status-${status.tone}`}>{status.label}</span>
        </div>
      </header>

      <Message state={nameState} />
      <Message state={roleState} />
      <Message state={activeState} />

      {/* 表示名（いつでも変えられる。経費・実績・給与明細などに出る名前）とよみがな（あいうえお順に並べるため） */}
      <form data-action-status={nameState.status} action={nameAction} className="member-card-row">
        <input type="hidden" name="member_id" value={props.id} />
        <label htmlFor={nameId} className="member-card-label">
          表示名・よみがな
        </label>
        <div className="member-card-inline">
          <div className="member-card-names">
            <input
              id={nameId}
              type="text"
              name="display_name"
              defaultValue={props.displayName ?? ''}
              placeholder="例: 山田 太郎"
              maxLength={50}
            />
            <input
              type="text"
              name="display_name_kana"
              defaultValue={props.displayNameKana ?? ''}
              placeholder="よみがな（例: やまだ たろう）"
              maxLength={50}
              aria-label="よみがな"
            />
          </div>
          <SmallSubmit label="変更" secondary />
        </div>
      </form>

      {/* ロール（選ぶ欄だけをここに置き、ボタンは最下段にまとめる） */}
      <div className="member-card-row">
        <label htmlFor={roleId} className="member-card-label">
          {hasCustomRoles ? 'ロール・役職' : 'ロール'}
        </label>
        {/*
          key を今のロール・役職にする: 変えた後に画面が更新されても、選択欄は最初に選ばれていた値のまま残る
          （選んだ値で作り直さないと、続けて「変更」を押したときに前の値へ戻してしまう）
        */}
        <select key={props.role} id={roleId} name="role" form={roleFormId} defaultValue={props.role}>
          {!currentListed && (
            <option value={props.role} disabled>
              役職を選んでください
            </option>
          )}
          {/* カードの中では短い名前にする（スマホで切れないように）。何ができるかは招待欄の選択肢と説明書 0 章 */}
          {baseOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {ROLE_SHORT[option.value] ?? option.label}
            </option>
          ))}
          {/* 役職（オーナーが作ったもの。作っていなければ出ない。ADR 0032） */}
          {hasCustomRoles && (
            <optgroup label="役職">
              {customOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>

      <div className="member-card-actions">
        <form data-action-status={roleState.status} id={roleFormId} action={roleAction}>
          <input type="hidden" name="member_id" value={props.id} />
          <SmallSubmit label={hasCustomRoles ? '変更' : 'ロール変更'} />
        </form>
        <form data-action-status={activeState.status} action={activeAction}>
          <input type="hidden" name="member_id" value={props.id} />
          <input type="hidden" name="activate" value={props.isActive ? 'false' : 'true'} />
          {props.isActive ? (
            <ConfirmSubmit
              label="停止する"
              confirmLabel="停止する"
              pendingLabel="停止しています…"
              confirmation={`${title} さんを停止します。\n停止するとすぐにログインできなくなります（記録は残り、あとで再開できます）。`}
              danger
            />
          ) : (
            <SmallSubmit label="再開する" />
          )}
        </form>
      </div>
    </article>
  )
}

function Message({ state }: { state: ActionResult }) {
  if (state.status === 'idle' || state.message === undefined) return null
  return (
    <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
      {state.message}
    </p>
  )
}

function SmallSubmit({ label, secondary = false }: { label: string; secondary?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className={secondary ? 'button secondary' : 'button'} disabled={pending}>
      {pending ? '保存しています…' : label}
    </button>
  )
}
