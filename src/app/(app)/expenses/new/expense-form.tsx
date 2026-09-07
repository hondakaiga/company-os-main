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

export function ExpenseForm({
  members,
  categories,
  partners,
  defaultPayerMemberId,
  today,
}: {
  members: readonly FormOption[]
  categories: readonly FormOption[]
  partners: readonly FormOption[]
  defaultPayerMemberId: string | null
  today: string
}) {
  const [uploaded, setUploaded] = useState<UploadedReceipt[]>([])
  const [payerKind, setPayerKind] = useState<'member' | 'other'>('member')
  const [paymentMethod, setPaymentMethod] = useState<string>('personal_advance')
  const [hasReceipt, setHasReceipt] = useState<'yes' | 'no'>('yes')

  // AI が読み取った下書き。人間が確認して確定する（要件 9-1）。
  const [draft, setDraft] = useState<ReceiptDraft | null>(null)

  /** AI が値を入れた項目。入力欄に印を付け、確認を促す。 */
  const [aiFilled, setAiFilled] = useState<Set<string>>(new Set())

  function applyDraft(next: ReceiptDraft): void {
    setDraft(next)

    const filled = new Set<string>()
    if (next.usedOn !== null) filled.add('used_on')
    if (next.amount !== null) filled.add('amount')
    if (next.taxRateType !== null) filled.add('tax_rate_type')
    if (next.merchant !== null) filled.add('partner_name_raw')
    if (next.categoryId !== null) filled.add('category_id')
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
          {/* 立替者 */}
          <div className="field">
            <label htmlFor="payer_kind">
              立替者<span className="required"> ※必須</span>
            </label>
            <select
              id="payer_kind"
              name="payer_kind"
              value={payerKind}
              onChange={(event) => setPayerKind(event.target.value as 'member' | 'other')}
            >
              <option value="member">メンバーから選ぶ</option>
              <option value="other">その他（自由入力）</option>
            </select>
          </div>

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

          {/* 支払方法 */}
          <div className="field">
            <label htmlFor="payment_method">
              支払方法<span className="required"> ※必須</span>
            </label>
            <select
              id="payment_method"
              name="payment_method"
              value={paymentMethod}
              onChange={(event) => setPaymentMethod(event.target.value)}
            >
              {PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {PAYMENT_METHOD_LABELS[method]}
                </option>
              ))}
            </select>
            <p className="hint">
              精算（会社から本人への返金）の対象になるのは「個人立替」だけです。
              法人カード・現金は記帳のみになります。
            </p>
          </div>

          {otherPayerConflict && (
            <p className="notice error" role="alert">
              「その他」の立替者は個人立替にできません。振込先を特定できないためです。
              立替者をメンバーから選ぶか、支払方法を変更してください。
            </p>
          )}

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
            <p className="hint">空欄の場合は申請日（{today}）を使います。</p>
          </div>

          {/* 勘定科目 */}
          <div className="field">
            <label htmlFor="category_id">
              勘定科目<span className="required"> ※必須</span>
            </label>
            <select
              key={`category-${draft?.categoryId ?? ''}`}
              id="category_id"
              name="category_id"
              defaultValue={draft?.categoryId ?? ''}
            >
              <option value="">選択してください</option>
              {categories.map((category) => (
                <option key={category.value} value={category.value}>
                  {category.label}
                </option>
              ))}
            </select>
            {aiFilled.has('category_id') && <AiBadge />}
            <p className="hint">
              判断に迷う場合は「わからない」を選んでください。経理担当者が後から確認します。
            </p>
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
                AI が読み取った値です。<strong>金額は必ず領収書と照合してください。</strong>
                誤りがそのまま精算額になります。
              </p>
            )}
            <p className="hint">1 円単位の整数で入力します。カンマや「円」は付けても構いません。</p>
          </div>

          {/* 税率 */}
          <div className="field">
            <label htmlFor="tax_rate_type">
              税率<span className="required"> ※必須</span>
            </label>
            <select
              key={`tax-${draft?.taxRateType ?? ''}`}
              id="tax_rate_type"
              name="tax_rate_type"
              defaultValue={draft?.taxRateType ?? 'rate_10'}
            >
              {TAX_RATE_TYPES.map((rate) => (
                <option key={rate} value={rate}>
                  {TAX_RATE_LABELS[rate]}
                </option>
              ))}
            </select>
            {aiFilled.has('tax_rate_type') && <AiBadge />}
            <p className="hint">分からない場合は「不明」で構いません。申請は止まりません。</p>
          </div>

          {/* 内容 */}
          <div className="field">
            <label htmlFor="description">
              内容<span className="required"> ※必須</span>
            </label>
            <input id="description" name="description" type="text" placeholder="◯◯商談のための移動" />
          </div>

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
            <input
              key={`merchant-${draft?.merchant ?? ''}`}
              id="partner_name_raw"
              name="partner_name_raw"
              type="text"
              placeholder="JR東海"
              defaultValue={draft?.merchant ?? ''}
            />
            {aiFilled.has('partner_name_raw') && <AiBadge />}
          </div>

          {/* 領収書の有無 */}
          <div className="field">
            <label htmlFor="has_receipt">
              領収書<span className="required"> ※必須</span>
            </label>
            <select
              id="has_receipt"
              name="has_receipt"
              value={hasReceipt}
              onChange={(event) => setHasReceipt(event.target.value as 'yes' | 'no')}
            >
              <option value="yes">あり</option>
              <option value="no">なし</option>
            </select>
            {hasReceipt === 'no' && (
              <p className="hint warning">
                領収書「なし」は月次集計で要確認として表示されます。
                消費税の仕入税額控除に影響する場合があります。
              </p>
            )}
            {hasReceipt === 'yes' && uploaded.length === 0 && (
              <p className="hint warning">
                領収書「あり」ですが、まだファイルが添付されていません。上の欄からアップロードしてください。
              </p>
            )}
          </div>

          {/* 備考 */}
          <div className="field">
            <label htmlFor="note">備考</label>
            <textarea id="note" name="note" rows={3} />
          </div>

          <div className="button-row">
            <SubmitButtons disabled={otherPayerConflict} />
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
