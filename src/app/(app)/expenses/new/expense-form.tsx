'use client'

import Link from 'next/link'
import { useActionState, useEffect, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { ChoiceGroup } from '@/components/choice-group'
import {
  resubmitEditedExpense,
  saveEditedExpense,
  saveExpenseDraft,
  submitExpense,
} from '@/modules/expenses/actions'
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  TAX_RATE_LABELS,
  TAX_RATE_TYPES,
} from '@/modules/expenses/domain/expense'
import type { ReceiptDraft, UploadedReceipt } from '@/modules/expenses/upload-result'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

import { ReceiptUpload } from './receipt-upload'

/**
 * 選択肢の形。
 *
 * ワンタップの選択肢（ChoiceGroup）は実績管理でも使うため
 * src/components/choice-group.tsx へ切り出した。
 * この型はその ChoiceOption と同じ形で、呼び出し側の読みやすさのために残している。
 */
export interface FormOption {
  value: string
  label: string
}

/**
 * 直すときの初期値（下書き・差戻しの経費）。
 * 新規のときは渡さない。
 */
export interface ExpenseFormInitial {
  expenseId: string
  payerMemberId: string | null
  payerNameOther: string | null
  usedOn: string | null
  amount: number
  paymentMethod: string
  categoryId: string
  taxRateType: string
  description: string
  partnerId: string | null
  partnerNameRaw: string | null
  hasReceipt: boolean
  note: string | null
  /** すでに添付してある領収書の数。ここで足した分は追加になる */
  receiptCount: number
}

/**
 * 経費の申請フォーム。
 *
 * 【入力を減らすことが最優先】
 *   使うのは、経理担当者のいない会社の社員で、移動中のスマホからの入力が多い。
 *   以前は 12 項目を上から順に埋める作りで、現場では重すぎた。
 *
 *   いまは「写真を送る → 日付と金額は AI が入れる → 支払方法と用途を押す」で終わる。
 *   立替者・税率・取引先・備考は、既定値で困らないものなので
 *   「詳しく入力する」に畳んである（畳んでいても値は送られる）。
 *
 * 【選ぶ項目はワンタップにする】
 *   選択肢が 3〜6 個しかない項目を、わざわざ開いて選ぶ必要はない。
 *   押せば決まるボタンにする。スマホでの操作回数が半分になる。
 */
interface ExpenseFormProps {
  members: readonly FormOption[]
  categories: readonly FormOption[]
  /** 会社設定で「勘定科目として扱う」が on か。off なら任意の「用途」として扱う。 */
  categoryRequired: boolean
  partners: readonly FormOption[]
  defaultPayerMemberId: string | null
  today: string
  /** 下書き・差戻しの経費を直すときの初期値。新規なら省略 */
  initial?: ExpenseFormInitial
}

/**
 * 新しく申請し終えたら、完了の表示と「続けて申請する」を出す（2026-11-01）。
 *
 * 以前は同じフォームのまま結果を上に出していたため、
 *   - 前の領収書（添付済みの画像・AI の読み取り結果）が残り、続けて申請すると次の経費に付いていた
 *   - 結果の文言が画面の上にあり、スマホでは見えなかった
 * 「続けて申請する」はフォームを丸ごと作り直す（key を変える）ので、前の経費の状態は残らない。
 */
export function ExpenseForm(props: ExpenseFormProps) {
  const [round, setRound] = useState(0)
  return (
    <ExpenseFormBody
      key={round}
      {...props}
      onAnother={() => {
        setRound((value) => value + 1)
        window.scrollTo({ top: 0 })
      }}
    />
  )
}

function ExpenseFormBody({
  members,
  categories,
  categoryRequired,
  partners,
  defaultPayerMemberId,
  today,
  initial,
  onAnother,
}: ExpenseFormProps & { onAnother: () => void }) {
  const editing = initial !== undefined
  const [uploaded, setUploaded] = useState<UploadedReceipt[]>([])
  // 領収書を送っている間は申請させない（送り終わる前に申請すると、領収書が付かないため）
  const [uploading, setUploading] = useState(false)
  const [payerKind, setPayerKind] = useState<'member' | 'other'>(
    initial !== undefined && initial.payerMemberId === null ? 'other' : 'member',
  )
  const [paymentMethod, setPaymentMethod] = useState<string>(initial?.paymentMethod ?? 'personal_advance')
  const [hasReceipt, setHasReceipt] = useState<'yes' | 'no'>(initial?.hasReceipt === false ? 'no' : 'yes')
  // 用途が任意の会社で「選ばずに申請」した経費は「わからない」に寄せて保存されている。
  // 直すときは、その値が選択肢に無ければ未選択から始める
  const [categoryId, setCategoryId] = useState<string>(
    initial !== undefined && categories.some((item) => item.value === initial.categoryId) ? initial.categoryId : '',
  )
  const [taxRate, setTaxRate] = useState<string>(initial?.taxRateType ?? 'rate_10')
  const existingReceipts = initial?.receiptCount ?? 0

  const categoryLabel = categoryRequired ? '勘定科目' : '用途'

  // AI が読み取った下書き。人間が確認して確定する（要件 9-1）。
  const [draft, setDraft] = useState<ReceiptDraft | null>(null)

  /** AI が値を入れた項目。入力欄に印を付け、確認を促す。 */
  const [aiFilled, setAiFilled] = useState<Set<string>>(new Set())

  function applyDraft(next: ReceiptDraft): void {
    setDraft(next)

    const filled = new Set<string>()
    // AI が読み取るのは日付と金額だけ
    if (next.usedOn !== null) filled.add('used_on')
    if (next.amount !== null) filled.add('amount')
    setAiFilled(filled)
  }

  const [state, formAction] = useActionState(
    async (previous: ActionResult, formData: FormData) => {
      const intent = formData.get('intent')
      if (editing) {
        return intent === 'draft'
          ? saveEditedExpense(previous, formData)
          : resubmitEditedExpense(previous, formData)
      }
      return intent === 'draft'
        ? saveExpenseDraft(previous, formData)
        : submitExpense(previous, formData)
    },
    IDLE,
  )

  // 「その他」の立替者は精算できないため、個人立替と組み合わせられない
  const otherPayerConflict = payerKind === 'other' && paymentMethod === 'personal_advance'

  const finished = !editing && state.status === 'success'
  useEffect(() => {
    if (finished) window.scrollTo({ top: 0 })
  }, [finished])

  if (finished) {
    return (
      <div className="panel stack" role="status">
        <p className="notice success" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
          {state.message}
        </p>
        <div className="button-row">
          <button type="button" className="button" onClick={onAnother}>
            続けて申請する
          </button>
          <Link href="/expenses" className="button secondary">
            申請した経費を見る
          </Link>
        </div>
      </div>
    )
  }

  return (
    <>
      {existingReceipts > 0 && (
        <p className="notice" role="status">
          この経費には領収書が {existingReceipts} 件添付されています。下で選んだ画像は追加になります
          （添付済みのものは消えません。電子帳簿保存法で、受け取った画像を残す必要があるためです）。
        </p>
      )}
      <ReceiptUpload
        uploaded={uploaded}
        onUploaded={(file, nextDraft) => {
          setUploaded((prev) => [...prev, file])
          if (nextDraft) applyDraft(nextDraft)
        }}
        onBusy={setUploading}
      />

      <div className="panel">
        <h2>申請内容</h2>

        {draft !== null && (
          <div className="notice" role="status">
            <p style={{ marginTop: 0 }}>
              <strong>領収書から自動入力しました。</strong>
              {' '}内容を領収書と見比べて確認してください。
            </p>
            <ul style={{ marginBottom: 0 }}>
              {draft.reviewMessages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </div>
        )}

        {state.status !== 'idle' && state.message !== undefined && (
          <p
            className={state.status === 'error' ? 'notice error' : 'notice success'}
            role="status"
            style={{ whiteSpace: 'pre-wrap' }}
          >
            {state.message}
          </p>
        )}

        {state.fieldErrors !== undefined && Object.keys(state.fieldErrors).length > 0 && (
          <ul className="notice error">
            {Object.entries(state.fieldErrors).map(([field, message]) => (
              <li key={field}>{message}</li>
            ))}
          </ul>
        )}

        <form data-action-status={state.status} id="expense-form" action={formAction} className="stack">
          {initial !== undefined && <input type="hidden" name="expense_id" value={initial.expenseId} />}
          {draft?.reviewId != null && (
            <input type="hidden" name="ai_review_id" value={draft.reviewId} />
          )}
          {/* ── よく使う項目（常に見える）────────────────────────── */}

          {/* 使用日 */}
          <div className="field">
            <label htmlFor="used_on">使用日</label>
            <input
              key={`used_on-${draft?.usedOn ?? ''}`}
              id="used_on"
              name="used_on"
              type="date"
              max={today}
              defaultValue={draft?.usedOn ?? initial?.usedOn ?? ''}
            />
            {aiFilled.has('used_on') && <AiBadge />}
            <p className="hint">空欄なら今日（{today}）になります。</p>
          </div>

          {/* 金額 */}
          <div className="field">
            <label htmlFor="amount">
              金額（税込）<span className="required"> ※必須</span>
            </label>
            <input
              key={`amount-${draft?.amount ?? ''}`}
              id="amount"
              name="amount"
              type="text"
              inputMode="numeric"
              placeholder="14280"
              defaultValue={draft?.amount ?? initial?.amount ?? ''}
            />
            {aiFilled.has('amount') && (
              <p className="hint warning">
                AI が読み取った値です。<strong>金額は必ず領収書と見比べてください。</strong>
                誤りがそのまま精算額になります。
              </p>
            )}
          </div>

          {/* 支払方法（ワンタップ） */}
          <fieldset className="field">
            <legend>
              支払方法<span className="required"> ※必須</span>
            </legend>
            <ChoiceGroup
              name="payment_method"
              value={paymentMethod}
              onChange={setPaymentMethod}
              options={PAYMENT_METHODS.map((method) => ({
                value: method,
                label: PAYMENT_METHOD_LABELS[method],
              }))}
            />
            <p className="hint">
              会社から本人へ返金されるのは「個人立替」だけです。法人カード・現金は記帳のみです。
            </p>
          </fieldset>

          {otherPayerConflict && (
            <p className="notice error" role="alert">
              「その他」の立替者は個人立替にできません。振込先を特定できないためです。
              下の「詳しく入力する」で立替者をメンバーに戻すか、支払方法を変えてください。
            </p>
          )}

          {/* 用途・勘定科目（ワンタップ） */}
          <fieldset className="field">
            <legend>
              {categoryLabel}
              {categoryRequired && <span className="required"> ※必須</span>}
            </legend>
            <ChoiceGroup
              name="category_id"
              value={categoryId}
              onChange={setCategoryId}
              options={categories}
              allowEmpty={!categoryRequired}
            />
            <p className="hint">
              {categoryRequired
                ? '判断に迷う場合は「わからない」を選んでください。経理担当者が後から確認します。'
                : '当てはまるものが無ければ、選ばずに申請して構いません。経理担当者が後から分類します。'}
            </p>
          </fieldset>

          {/* 内容 */}
          <div className="field">
            <label htmlFor="description">
              内容<span className="required"> ※必須</span>
            </label>
            <input
              id="description"
              name="description"
              type="text"
              placeholder="◯◯商談のための移動"
              defaultValue={initial?.description ?? ''}
            />
          </div>

          {/* 領収書の有無は、写真が無いときだけ聞く */}
          {uploaded.length === 0 && existingReceipts === 0 ? (
            <fieldset className="field">
              <legend>
                領収書<span className="required"> ※必須</span>
              </legend>
              <ChoiceGroup
                name="has_receipt"
                value={hasReceipt}
                onChange={(value) => setHasReceipt(value as 'yes' | 'no')}
                options={[
                  { value: 'yes', label: 'あり（これから添付）' },
                  { value: 'no', label: 'なし' },
                ]}
              />
              {hasReceipt === 'no' && (
                <p className="hint warning">
                  領収書「なし」は月次集計で要確認として表示されます。
                  消費税の仕入税額控除に影響する場合があります。
                </p>
              )}
              {hasReceipt === 'yes' && (
                <p className="hint warning">
                  まだファイルが添付されていません。上の「ファイル」で写真を選んでください（選ぶとすぐに送られます）。
                </p>
              )}
            </fieldset>
          ) : (
            <input type="hidden" name="has_receipt" value="yes" />
          )}

          {/* ── ここから下は既定値のままで困らない項目 ───────────── */}
          <details className="more">
            <summary>詳しく入力する（立替者・税率・取引先・備考）</summary>

            <div className="stack" style={{ marginTop: 16 }}>
              {/* 立替者 */}
              <fieldset className="field">
                <legend>立替者</legend>
                <ChoiceGroup
                  name="payer_kind"
                  value={payerKind}
                  onChange={(value) => setPayerKind(value as 'member' | 'other')}
                  options={[
                    { value: 'member', label: 'メンバーから選ぶ' },
                    { value: 'other', label: 'その他（自由入力）' },
                  ]}
                />
              </fieldset>

              {payerKind === 'member' ? (
                <div className="field">
                  <label htmlFor="payer_member_id">メンバー</label>
                  <select
                    id="payer_member_id"
                    name="payer_member_id"
                    defaultValue={initial?.payerMemberId ?? defaultPayerMemberId ?? ''}
                  >
                    <option value="">選択してください</option>
                    {members.map((member) => (
                      <option key={member.value} value={member.value}>
                        {member.label}
                      </option>
                    ))}
                  </select>
                  <p className="hint">既定はあなたです。他の人の立替を代わりに申請するときだけ変えてください。</p>
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="payer_name_other">立替者名</label>
                  <input
                    id="payer_name_other"
                    name="payer_name_other"
                    type="text"
                    defaultValue={initial?.payerNameOther ?? ''}
                  />
                  <p className="hint">
                    メンバー以外が立て替えた場合に使います。
                    <strong>振込先を特定できないため精算はできません。</strong>
                    支払方法は法人カードまたは現金を選んでください。
                  </p>
                </div>
              )}

              {/* 税率 */}
              <fieldset className="field">
                <legend>税率</legend>
                <ChoiceGroup
                  name="tax_rate_type"
                  value={taxRate}
                  onChange={setTaxRate}
                  options={TAX_RATE_TYPES.map((rate) => ({ value: rate, label: TAX_RATE_LABELS[rate] }))}
                />
                <p className="hint">ほとんどの場合は 10% のままで構いません。</p>
              </fieldset>

              {/* 店舗・取引先。取引先のマスタは見られる人だけに出す（048。メンバーには見えない）。
                  出さないときは partner_id を送らず、保存済みの取引先はそのまま残す（サーバー側） */}
              {partners.length > 0 && (
                <div className="field">
                  <label htmlFor="partner_id">取引先（マスタから選択）</label>
                  <select id="partner_id" name="partner_id" defaultValue={initial?.partnerId ?? ''}>
                    <option value="">選択しない</option>
                    {partners.map((partner) => (
                      <option key={partner.value} value={partner.value}>
                        {partner.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field">
                <label htmlFor="partner_name_raw">{partners.length > 0 ? '店舗名（マスタに無い場合）' : '店舗名・支払先'}</label>
                <input
                  id="partner_name_raw"
                  name="partner_name_raw"
                  type="text"
                  placeholder="JR東海"
                  defaultValue={initial?.partnerNameRaw ?? ''}
                />
              </div>

              {/* 備考 */}
              <div className="field">
                <label htmlFor="note">備考</label>
                <textarea id="note" name="note" rows={3} defaultValue={initial?.note ?? ''} />
              </div>
            </div>
          </details>

          <div className="button-row">
            <SubmitButtons disabled={otherPayerConflict || uploading} editing={editing} />
          </div>
        </form>
      </div>
    </>
  )
}

/** AI が値を入れた項目であることを示す印。 */
function AiBadge() {
  return <span className="ai-badge">AI が自動入力しました。確認してください</span>
}

function SubmitButtons({ disabled, editing }: { disabled: boolean; editing: boolean }) {
  const { pending } = useFormStatus()

  return (
    <>
      <button type="submit" name="intent" value="submit" className="button" disabled={pending || disabled}>
        {pending ? '送信しています…' : editing ? '直して申請する' : '申請する'}
      </button>
      <button
        type="submit"
        name="intent"
        value="draft"
        className="button secondary"
        disabled={pending || disabled}
      >
        {editing ? '保存だけする' : '下書き保存'}
      </button>
    </>
  )
}
