'use client'

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { saveInvoiceAction } from '@/modules/invoices/actions'
import { calcDueDate, formatPlainDate, parsePlainDate, type PaymentTermRule } from '@/modules/invoices/domain/due-date'
import { parseInvoiceItems, parseItemRows, type ItemRowInput } from '@/modules/invoices/domain/parse-items'
import { calcInvoiceTotals, type TaxRound } from '@/modules/invoices/domain/tax'
import { IDLE } from '@/modules/shared/action-result'
import { calcLineAmount } from '@/modules/shared/domain/integer-math'

const YEN = new Intl.NumberFormat('ja-JP')

export interface PartnerOption {
  id: string
  name: string
  email: string | null
  ccEmails: string[]
  paymentTermLabel: string | null
  paymentTermRule: PaymentTermRule | null
}

/** 選べる振込先（登録済みの口座。既定が先頭）。 */
export interface BankAccountOption {
  id: string
  /** 「メイン口座」など、見分けるための名前。PDF には出ない。 */
  label: string
  /** 「銀行名 支店名 普通 1234567」。選んだ内容を目で確かめるために出す。 */
  description: string
  accountHolder: string
  isDefault: boolean
}

/** 「＋ 新規取引先」で選べる値（会社設定の区分と、支払サイトのマスタ）。 */
export interface NewPartnerChoices {
  categories: string[]
  paymentTerms: Array<{ id: string; label: string; rule: PaymentTermRule | null }>
}

/** 取引先の選択肢のうち「新規取引先」を表す値。 */
export const NEW_PARTNER = '__new__'

export interface InvoiceFormDefaults {
  invoiceId: string | null
  invoiceNumber: string | null
  partnerId: string | null
  issueDate: string
  dueDate: string | null
  subject: string
  note: string | null
  items: ItemRowInput[]
  /** この請求書に設定されている振込先。新規作成では null（既定の口座が選ばれる）。 */
  bankAccountId: string | null
  /** 振込先が一覧から削除されている場合に、その口座の名前を出すために使う。 */
  bankLabel: string | null
  sendMode: 'now' | 'schedule'
  /** 'YYYY-MM-DDTHH:mm'（日本時間） */
  sendAt: string | null
}

const EMPTY_ROW: ItemRowInput = { name: '', quantity: '1', unitPrice: '', taxRate: '10' }

/**
 * 取引先ごとの前回の請求書（新しく作るとき、前回の内容から始めるため）。
 * 件名・品目名の「9月分」は、写すときに「10月分」へ進めてある。
 */
export interface PreviousInvoice {
  /** 例: INV-2026-0012（9月分 業務委託） */
  label: string
  subject: string
  note: string | null
  bankAccountId: string | null
  items: ItemRowInput[]
}

/**
 * 請求書の作成・修正フォーム（要件 6-2）。
 *
 * 【GAS 版の「請求書発行フォーム」と同じ項目・同じ動き】
 *   取引先（最近使った順・＋ 新規取引先）→ 新規取引先の情報 → 請求日 → 請求概要 → 明細
 *   → 支払期日 → 備考 → 送信タイミング → 予約日時
 *   - 請求日・支払期日は空欄でよい（今日／支払サイトから自動計算）
 *   - 明細は「品目名,数量,単価,税率」の書き方が既定。表での入力にも切り替えられる
 *   - 送信タイミングは希望。実際に送る・予約するのは承認者が PDF を確認してから
 *
 * 金額は入力させない。下の合計は目安の表示で、保存時に DB が明細から計算し直す。
 */
export function InvoiceForm({
  partners,
  bankAccounts,
  defaults,
  taxRound,
  newPartnerChoices,
  today,
  previousByPartner,
  appliedLabel = null,
}: {
  partners: readonly PartnerOption[]
  bankAccounts: readonly BankAccountOption[]
  defaults: InvoiceFormDefaults
  taxRound: TaxRound
  newPartnerChoices: NewPartnerChoices
  /** 請求日が空欄のときに使う日付（日本時間の今日）。 */
  today: string
  /**
   * 取引先ごとの前回の請求書（新規作成のときだけ）。取引先を選ぶと、まだ何も入れていなければ前回の内容を入れる。
   * 2026-10-25 利用者の指示「二回目以降は前月を自動入力して、そこから手動編集」。
   */
  previousByPartner?: Readonly<Record<string, PreviousInvoice>>
  /** 最初から前回の内容を入れて開いたときの、元の請求書 */
  appliedLabel?: string | null
}) {
  const [state, formAction] = useActionState(saveInvoiceAction, IDLE)

  const [partnerId, setPartnerId] = useState(defaults.partnerId ?? '')
  const [issueDate, setIssueDate] = useState(defaults.issueDate)
  // 明細は GAS 版と同じ「まとめて書く」を既定にする。対象外（0%）の行がある請求書だけは表で開く
  const hasExemptRow = defaults.items.some((item) => item.taxRate === '0')
  const [mode, setMode] = useState<'rows' | 'bulk'>(hasExemptRow ? 'rows' : 'bulk')
  const [rows, setRows] = useState<ItemRowInput[]>(
    defaults.items.length > 0 ? [...defaults.items, { ...EMPTY_ROW }] : [{ ...EMPTY_ROW }, { ...EMPTY_ROW }],
  )
  const [bulk, setBulk] = useState(hasExemptRow ? '' : rowsToBulk(defaults.items))
  const [sendMode, setSendMode] = useState<'now' | 'schedule'>(defaults.sendMode)
  const [subject, setSubject] = useState(defaults.subject)
  const [note, setNote] = useState(defaults.note ?? '')
  const [appliedFrom, setAppliedFrom] = useState<string | null>(appliedLabel)

  // 振込先: 既定の口座を最初から選んでおく。
  // この請求書の振込先が一覧から削除されている場合は、空（＝変更しない）で開く。
  const savedBankIsKnown = bankAccounts.some((account) => account.id === defaults.bankAccountId)
  const [bankAccountId, setBankAccountId] = useState(
    savedBankIsKnown
      ? defaults.bankAccountId!
      : defaults.bankLabel !== null
        ? ''
        : (bankAccounts.find((account) => account.isDefault)?.id ?? bankAccounts[0]?.id ?? ''),
  )
  const selectedBank = bankAccounts.find((account) => account.id === bankAccountId)
  const [newTermId, setNewTermId] = useState(newPartnerChoices.paymentTerms[0]?.id ?? '')

  const previous = previousByPartner?.[partnerId]

  const applyPrevious = (item: PreviousInvoice): void => {
    setSubject(item.subject)
    setNote(item.note ?? '')
    const exempt = item.items.some((row) => row.taxRate === '0')
    setMode(exempt ? 'rows' : 'bulk')
    setRows([...item.items, { ...EMPTY_ROW }])
    setBulk(exempt ? '' : rowsToBulk(item.items))
    if (item.bankAccountId !== null && bankAccounts.some((account) => account.id === item.bankAccountId)) {
      setBankAccountId(item.bankAccountId)
    }
    setAppliedFrom(item.label)
  }

  const nothingEntered =
    subject.trim() === '' &&
    note.trim() === '' &&
    bulk.trim() === '' &&
    rows.every((row) => row.name.trim() === '' && row.unitPrice.trim() === '')

  const choosePartner = (id: string): void => {
    setPartnerId(id)
    setAppliedFrom(null)
    const item = previousByPartner?.[id]
    // 何も入れていないときだけ自動で入れる（入れかけの内容を消さない）
    if (item !== undefined && nothingEntered) applyPrevious(item)
  }

  const isNewPartner = partnerId === NEW_PARTNER
  const partner = partners.find((item) => item.id === partnerId)
  const termRule = isNewPartner
    ? (newPartnerChoices.paymentTerms.find((term) => term.id === newTermId)?.rule ?? null)
    : (partner?.paymentTermRule ?? null)
  const termLabel = isNewPartner
    ? (newPartnerChoices.paymentTerms.find((term) => term.id === newTermId)?.label ?? null)
    : (partner?.paymentTermLabel ?? null)

  // 支払期日の自動計算（空欄のときに使われる値を先に見せる）。請求日が空欄なら今日で計算する
  const issuePlain = parsePlainDate(issueDate === '' ? today : issueDate)
  const autoDueDate = issuePlain === null ? null : formatPlainDate(calcDueDate(issuePlain, termRule))

  const parsed = mode === 'bulk' ? parseInvoiceItems(bulk) : parseItemRows(rows)
  const totals = parsed.ok ? calcInvoiceTotals(parsed.items, taxRound) : null

  function updateRow(index: number, patch: Partial<ItemRowInput>): void {
    setRows((prev) => {
      const next = prev.map((row, i) => (i === index ? { ...row, ...patch } : row))
      // 最後の行に入力されたら、空の行を 1 つ足す
      const last = next[next.length - 1]!
      if (last.name.trim() !== '' || last.unitPrice.trim() !== '') next.push({ ...EMPTY_ROW })
      return next
    })
  }

  function removeRow(index: number): void {
    setRows((prev) => (prev.length <= 1 ? [{ ...EMPTY_ROW }] : prev.filter((_, i) => i !== index)))
  }

  const [modeNotice, setModeNotice] = useState<string | null>(null)

  function switchToBulk(): void {
    const used = rows.filter((row) => row.name.trim() !== '')

    // 貼り付け形式（GAS 版）は税率 10 / 8 しか表せない。
    // 「対象外」の行を写すと 10% として読まれてしまうため、切り替えさせない。
    if (used.some((row) => row.taxRate === '0')) {
      setModeNotice('「対象外」の明細があるため、まとめて書く形式には切り替えられません。表のまま入力してください。')
      return
    }

    // 表で入れた内容を書き方の形式に写してから切り替える
    if (bulk.trim() === '') setBulk(rowsToBulk(used))
    setModeNotice(null)
    setMode('bulk')
  }

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="invoice_id" value={defaults.invoiceId ?? ''} />
      <input type="hidden" name="input_mode" value={mode} />

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status" style={{ whiteSpace: 'pre-wrap' }}>
          {state.message}
        </p>
      )}

      <section className="panel stack">
        <h2>取引先</h2>

        <div className="field">
          <label htmlFor="partner_id">
            取引先 <span className="required">※必須</span>
          </label>
          <select id="partner_id" name="partner_id" value={partnerId} onChange={(event) => choosePartner(event.target.value)} required>
            <option value="">選択</option>
            {partners.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            <option value={NEW_PARTNER}>＋ 新規取引先</option>
          </select>
          {state.fieldErrors?.['partner_id'] !== undefined && <p className="hint warning">{state.fieldErrors['partner_id']}</p>}
          <p className="hint">最近請求書を作った取引先から順に並んでいます。</p>
          {appliedFrom !== null && (
            <p className="hint success-hint">
              前回（{appliedFrom}）の内容を入れました（件名などの「○月」は 1 か月進めてあります）。金額と件名を確かめて直してください。
            </p>
          )}
          {appliedFrom === null && previous !== undefined && (
            <div className="button-row">
              <button type="button" className="button secondary" onClick={() => applyPrevious(previous)}>
                前回（{previous.label}）の内容を入れる
              </button>
              <span className="hint">いま入っている件名・明細・備考は置き換わります。</span>
            </div>
          )}
          {partner !== undefined && (
            <p className="hint">
              宛先: {partner.email ?? '（未登録。承認時に入力します）'}
              {partner.ccEmails.length > 0 ? ` ／ CC: ${partner.ccEmails.join(', ')}` : ''}
            </p>
          )}
        </div>
      </section>

      {isNewPartner && (
        <section className="panel stack">
          <h2>新規取引先の情報</h2>
          <p className="muted">
            ここで入力した内容は取引先マスタに自動で登録され、次回からは「取引先」の一覧から選べるようになります。
            同じ会社名の取引先がすでにある場合は、その取引先を使います。
          </p>

          <div className="field">
            <label htmlFor="new_name">
              会社名 <span className="required">※必須</span>
            </label>
            <input id="new_name" name="new_name" type="text" required />
            {state.fieldErrors?.['new_name'] !== undefined && <p className="hint warning">{state.fieldErrors['new_name']}</p>}
          </div>

          <div className="field">
            <label htmlFor="new_department">部署</label>
            <input id="new_department" name="new_department" type="text" />
          </div>

          <div className="field">
            <label htmlFor="new_contact_name">担当者名</label>
            <input id="new_contact_name" name="new_contact_name" type="text" />
          </div>

          <fieldset className="field">
            <legend>敬称</legend>
            <label className="radio">
              <input type="radio" name="new_honorific" value="御中" defaultChecked /> 御中
            </label>
            <label className="radio">
              <input type="radio" name="new_honorific" value="様" /> 様
            </label>
          </fieldset>

          {newPartnerChoices.categories.length > 0 && (
            <fieldset className="field">
              <legend>区分</legend>
              {newPartnerChoices.categories.map((category, index) => (
                <label key={category} className="radio">
                  <input type="radio" name="new_category" value={category} defaultChecked={index === 0} /> {category}
                </label>
              ))}
            </fieldset>
          )}

          <div className="field">
            <label htmlFor="new_email">宛先メールアドレス</label>
            <input id="new_email" name="new_email" type="email" />
            {state.fieldErrors?.['new_email'] !== undefined && <p className="hint warning">{state.fieldErrors['new_email']}</p>}
          </div>

          <div className="field">
            <label htmlFor="new_cc">CC</label>
            <input id="new_cc" name="new_cc" type="text" placeholder="複数ある場合はカンマで区切ります" />
            {state.fieldErrors?.['new_cc'] !== undefined && <p className="hint warning">{state.fieldErrors['new_cc']}</p>}
          </div>

          {newPartnerChoices.paymentTerms.length > 0 && (
            <fieldset className="field">
              <legend>支払サイト</legend>
              {newPartnerChoices.paymentTerms.map((term) => (
                <label key={term.id} className="radio">
                  <input
                    type="radio"
                    name="new_payment_term_id"
                    value={term.id}
                    checked={newTermId === term.id}
                    onChange={() => setNewTermId(term.id)}
                  />{' '}
                  {term.label}
                </label>
              ))}
            </fieldset>
          )}
        </section>
      )}

      <section className="panel stack">
        <h2>請求内容</h2>

        <div className="field">
          <label htmlFor="issue_date">請求日</label>
          <input id="issue_date" name="issue_date" type="date" value={issueDate} onChange={(event) => setIssueDate(event.target.value)} />
          <p className="hint">空欄の場合、保存した日が自動で入ります。過去や未来の日付にしたい場合のみ入力してください。</p>
        </div>

        <div className="field">
          <label htmlFor="subject">
            請求概要 <span className="required">※必須</span>
          </label>
          <input
            id="subject"
            name="subject"
            type="text"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            required
          />
          <p className="hint">ファイル名になります。例：8月分改善コンサル費</p>
        </div>
      </section>

      <section className="panel stack">
        <h2>振込先</h2>

        {bankAccounts.length === 0 ? (
          <p className="notice">
            振込先が 1 件も登録されていません。このままでも請求書は作れますが、PDF に振込先が印字されません。
            「振込先」の画面（管理者のみ）で登録してください。
          </p>
        ) : (
          <div className="field">
            <label htmlFor="bank_account_id">振込先</label>
            <select
              id="bank_account_id"
              name="bank_account_id"
              value={bankAccountId}
              onChange={(event) => setBankAccountId(event.target.value)}
            >
              {!savedBankIsKnown && defaults.bankLabel !== null && (
                <option value="">{defaults.bankLabel}（一覧から削除済み・変更しない）</option>
              )}
              {bankAccounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.label}
                  {account.isDefault ? '（既定）' : ''}
                </option>
              ))}
            </select>
            {selectedBank !== undefined ? (
              <p className="hint">
                {selectedBank.description} ／ 口座名義 {selectedBank.accountHolder}
              </p>
            ) : (
              <p className="hint">この請求書に設定されている振込先をそのまま使います。</p>
            )}
            <p className="hint">
              この内容が PDF に印字され、請求書に残ります。あとで口座を編集・削除しても、この請求書の振込先は変わりません。
            </p>
            {state.fieldErrors?.['bank_account_id'] !== undefined && (
              <p className="hint warning">{state.fieldErrors['bank_account_id']}</p>
            )}
          </div>
        )}
      </section>

      <section className="panel stack">
        <div className="page-head" style={{ marginBottom: 0 }}>
          <h2 style={{ margin: 0 }}>明細</h2>
          <div className="segmented" role="group" aria-label="明細の入力方法">
            <button type="button" aria-pressed={mode === 'bulk'} onClick={switchToBulk}>
              まとめて書く
            </button>
            <button type="button" aria-pressed={mode === 'rows'} onClick={() => setMode('rows')}>
              表で入力
            </button>
          </div>
        </div>

        {modeNotice !== null && <p className="notice">{modeNotice}</p>}

        {mode === 'rows' ? (
          <div className="table-scroll">
            <table className="item-table">
              <thead>
                <tr>
                  <th className="col-name">品目</th>
                  <th className="col-qty">数量</th>
                  <th className="col-price">単価（円・税抜）</th>
                  <th className="col-rate">税率</th>
                  <th className="col-amount amount">金額</th>
                  <th aria-label="削除" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  // 行ごとの金額は、その行だけを検証して計算する（空行・誤りの行は「—」）
                  const single = parseItemRows([row])
                  const lineAmount =
                    single.ok && single.items[0] !== undefined
                      ? calcLineAmount(single.items[0].quantity, single.items[0].unitPrice)
                      : null
                  return (
                    <tr key={index}>
                      <td className="col-name">
                        <input name="item_name" value={row.name} aria-label={`${index + 1} 行目の品目`} onChange={(event) => updateRow(index, { name: event.target.value })} />
                      </td>
                      <td className="col-qty">
                        <input name="item_quantity" inputMode="decimal" value={row.quantity} aria-label={`${index + 1} 行目の数量`} onChange={(event) => updateRow(index, { quantity: event.target.value })} />
                      </td>
                      <td className="col-price">
                        <input name="item_unit_price" inputMode="numeric" value={row.unitPrice} placeholder="値引きは -1000" aria-label={`${index + 1} 行目の単価`} onChange={(event) => updateRow(index, { unitPrice: event.target.value })} />
                      </td>
                      <td className="col-rate">
                        <select name="item_tax_rate" value={row.taxRate} aria-label={`${index + 1} 行目の税率`} onChange={(event) => updateRow(index, { taxRate: event.target.value })}>
                          <option value="10">10%</option>
                          <option value="8">8%（軽減）</option>
                          <option value="0">対象外</option>
                        </select>
                      </td>
                      <td className="col-amount amount">{lineAmount !== null ? `${YEN.format(lineAmount)}円` : '—'}</td>
                      <td>
                        <button type="button" className="button secondary" style={{ padding: '4px 10px', minWidth: 0 }} onClick={() => removeRow(index)} aria-label={`${index + 1} 行目を削除`}>
                          ×
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="bulk_items">
              明細 <span className="required">※必須</span>
            </label>
            <textarea
              id="bulk_items"
              name="bulk_items"
              rows={8}
              value={bulk}
              onChange={(event) => setBulk(event.target.value)}
              placeholder={'改善コンサル費（8月分）,1,300000\nサーバー利用料,3,5000'}
            />
            <div className="hint">
              <p style={{ margin: 0 }}>1行につき1明細を書いてください。形式：品目名,数量,単価,税率</p>
              <ul style={{ margin: '4px 0 0', paddingLeft: '1.2em' }}>
                <li>税率は省略できます（省略時は10%）。軽減税率の場合のみ 8 と書いてください</li>
                <li>数量と単価はカンマなしの半角数字で入力してください（全角数字や「円」「¥」が混ざっていても読み取ります）</li>
                <li>値引きは単価をマイナスにしてください</li>
              </ul>
              <p style={{ margin: '4px 0 0' }}>
                【記入例】
                <br />
                改善コンサル費（8月分）,1,300000
                <br />
                サーバー利用料,3,5000
              </p>
            </div>
          </div>
        )}

        {!parsed.ok && (mode === 'bulk' ? bulk.trim() !== '' : rows.some((row) => row.name.trim() !== '')) && (
          <ul className="notice error">
            {parsed.errors.map((error) => (
              <li key={`${error.lineNo}-${error.message}`}>
                {error.lineNo} 行目: {error.message}
              </li>
            ))}
          </ul>
        )}

        {totals !== null && (
          <table className="totals-preview" aria-label="合計の目安">
            <tbody>
              <tr>
                <td>10%対象</td>
                <td className="amount">{YEN.format(totals.base10)}円</td>
              </tr>
              <tr>
                <td>消費税(10%)</td>
                <td className="amount">{YEN.format(totals.tax10)}円</td>
              </tr>
              {totals.hasReducedRate && (
                <>
                  <tr>
                    <td>8%対象</td>
                    <td className="amount">{YEN.format(totals.base8)}円</td>
                  </tr>
                  <tr>
                    <td>消費税(8%)</td>
                    <td className="amount">{YEN.format(totals.tax8)}円</td>
                  </tr>
                </>
              )}
              {totals.baseExempt !== 0 && (
                <tr>
                  <td>対象外</td>
                  <td className="amount">{YEN.format(totals.baseExempt)}円</td>
                </tr>
              )}
              <tr className="grand">
                <td>合計（税込）</td>
                <td className="amount">{YEN.format(totals.total)}円</td>
              </tr>
            </tbody>
          </table>
        )}
      </section>

      <section className="panel stack">
        <div className="field">
          <label htmlFor="due_date">支払期日</label>
          <input id="due_date" name="due_date" type="date" defaultValue={defaults.dueDate ?? ''} />
          <p className="hint">
            空欄なら取引先の支払サイト{termLabel !== null ? `（${termLabel}）` : '（未設定のため翌月末）'}から自動計算します
            {autoDueDate !== null ? `。この請求書なら ${autoDueDate.replaceAll('-', '/')} になります` : ''}。
          </p>
        </div>

        <div className="field">
          <label htmlFor="note">備考</label>
          <textarea id="note" name="note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
          <p className="hint">軽減税率の品目があるときは「※は軽減税率対象」が自動で追記されます。</p>
        </div>

        <fieldset className="field">
          <legend>
            送信タイミング <span className="required">※必須</span>
          </legend>
          <label className="radio">
            <input type="radio" name="send_timing" value="now" checked={sendMode === 'now'} onChange={() => setSendMode('now')} />{' '}
            今すぐ確認して送信
          </label>
          <label className="radio">
            <input
              type="radio"
              name="send_timing"
              value="schedule"
              checked={sendMode === 'schedule'}
              onChange={() => setSendMode('schedule')}
            />{' '}
            日時を指定して予約
          </label>
        </fieldset>

        <div className="field">
          <label htmlFor="send_at">予約日時</label>
          <input
            id="send_at"
            name="send_at"
            type="datetime-local"
            step={300}
            defaultValue={defaults.sendAt ?? ''}
            disabled={sendMode !== 'schedule'}
            required={sendMode === 'schedule'}
          />
          <p className="hint">「日時を指定して予約」を選んだ場合のみ入力してください（日本時間）。</p>
          {state.fieldErrors?.['send_at'] !== undefined && <p className="hint warning">{state.fieldErrors['send_at']}</p>}
        </div>
      </section>

      <p className="muted">
        保存すると「送信待ち」になります。この時点では取引先に送信されません。
        承認者（管理者）が PDF を確認して「送信する」または「予約を承認」を押したときに送られます。
        {defaults.invoiceNumber !== null ? `番号 ${defaults.invoiceNumber} は変わりません。` : '請求書番号は、承認者が送信・予約するときに自動で付きます（作りかけのうちは番号を使わないので、削除しても欠番になりません）。'}
      </p>

      <SubmitButton disabled={!parsed.ok} label={defaults.invoiceId === null ? '保存する（送信待ちにする）' : '修正を保存する'} />
    </form>
  )
}

function SubmitButton({ disabled, label }: { disabled: boolean; label: string }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending || disabled}>
      {pending ? '保存しています…' : label}
    </button>
  )
}

/** 表の明細を「品目名,数量,単価,税率」の書き方に写す（税率 10% は省略）。 */
function rowsToBulk(rows: readonly ItemRowInput[]): string {
  return rows
    .filter((row) => row.name.trim() !== '')
    .map((row) => `${row.name},${row.quantity || '1'},${row.unitPrice}${row.taxRate === '8' ? ',8' : ''}`)
    .join('\n')
}
