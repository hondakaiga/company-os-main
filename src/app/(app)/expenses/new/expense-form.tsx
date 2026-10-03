'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveExpenseDraft, submitExpense } from '@/modules/expenses/actions'
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  TAX_RATE_LABELS,
  TAX_RATE_TYPES,
} from '@/modules/expenses/domain/expense'
import type { ReceiptDraft, UploadedReceipt } from '@/modules/expenses/upload-result'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

import { ReceiptUpload } from './receipt-upload'

export interface FormOption {
  value: string
  label: string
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
export function ExpenseForm({
  members,
  categories,
  categoryRequired,
  partners,
  defaultPayerMemberId,
  today,
}: {
  members: readonly FormOption[]
  categories: readonly FormOption[]
  /** 会社設定で「勘定科目として扱う」が on か。off なら任意の「用途」として扱う。 */
  categoryRequired: boolean
  partners: readonly FormOption[]
  defaultPayerMemberId: string | null
  today: string
}) {
  const [uploaded, setUploaded] = useState<UploadedReceipt[]>([])
  const [payerKind, setPayerKind] = useState<'member' | 'other'>('member')
  const [paymentMethod, setPaymentMethod] = useState<string>('personal_advance')
  const [hasReceipt, setHasReceipt] = useState<'yes' | 'no'>('yes')
  const [categoryId, setCategoryId] = useState<string>('')
  const [taxRate, setTaxRate] = useState<string>('rate_10')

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
      return intent === 'draft'
        ? saveExpenseDraft(previous, formData)
        : submitExpense(previous, formData)
    },
    IDLE,
  )

  // 「その他」の立替者は精算できないため、個人立替と組み合わせられない
  const otherPayerConflict = payerKind === 'other' && paymentMethod === 'personal_advance'

  return (
    <>
      <ReceiptUpload
        uploaded={uploaded}
        onUploaded={(file, nextDraft) => {
          setUploaded((prev) => [...prev, file])
          if (nextDraft) applyDraft(nextDraft)
        }}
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

        <form id="expense-form" action={formAction} className="stack">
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
              defaultValue={draft?.usedOn ?? ''}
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
              defaultValue={draft?.amount ?? ''}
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
            <input id="description" name="description" type="text" placeholder="◯◯商談のための移動" />
          </div>

          {/* 領収書の有無は、写真が無いときだけ聞く */}
          {uploaded.length === 0 ? (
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
                  まだファイルが添付されていません。上の欄からアップロードしてください。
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
                  <select id="payer_member_id" name="payer_member_id" defaultValue={defaultPayerMemberId ?? ''}>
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
                  <input id="payer_name_other" name="payer_name_other" type="text" />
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

              {/* 店舗・取引先 */}
              <div className="field">
                <label htmlFor="partner_id">取引先（マスタから選択）</label>
                <select id="partner_id" name="partner_id" defaultValue="">
                  <option value="">選択しない</option>
                  {partners.map((partner) => (
                    <option key={partner.value} value={partner.value}>
                      {partner.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="partner_name_raw">店舗名（マスタに無い場合）</label>
                <input id="partner_name_raw" name="partner_name_raw" type="text" placeholder="JR東海" />
              </div>

              {/* 備考 */}
              <div className="field">
                <label htmlFor="note">備考</label>
                <textarea id="note" name="note" rows={3} />
              </div>
            </div>
          </details>

          <div className="button-row">
            <SubmitButtons disabled={otherPayerConflict} />
          </div>
        </form>
      </div>
    </>
  )
}

/**
 * 押せば決まる選択肢（ワンタップ）。
 *
 * 選択肢が 3〜6 個しかない項目で、開いて選ぶ操作をさせないためのもの。
 * 実体はラジオボタンなので、キーボードでも読み上げでも普通に扱える。
 */
function ChoiceGroup({
  name,
  value,
  onChange,
  options,
  allowEmpty = false,
}: {
  name: string
  value: string
  onChange: (value: string) => void
  options: readonly FormOption[]
  /** 選ばない状態を許すか（任意の項目で使う）。 */
  allowEmpty?: boolean
}) {
  return (
    <div className="choice-group">
      {options.map((option) => (
        <label key={option.value} className="choice">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
      {allowEmpty && value !== '' && (
        <button type="button" className="choice-clear" onClick={() => onChange('')}>
          選択を外す
        </button>
      )}
    </div>
  )
}

/** AI が値を入れた項目であることを示す印。 */
function AiBadge() {
  return <span className="ai-badge">AI が自動入力しました。確認してください</span>
}

function SubmitButtons({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus()

  return (
    <>
      <button type="submit" name="intent" value="submit" className="button" disabled={pending || disabled}>
        {pending ? '送信しています…' : '申請する'}
      </button>
      <button
        type="submit"
        name="intent"
        value="draft"
        className="button secondary"
        disabled={pending || disabled}
      >
        下書き保存
      </button>
    </>
  )
}
