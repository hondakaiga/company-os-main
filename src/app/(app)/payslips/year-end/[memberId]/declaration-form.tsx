'use client'

/**
 * 年末調整の申告内容の入力（管理者。2026-10-26・ADR 0026。本人の申告にも使う。041・ADR 0027）。
 *
 *   mode="admin": 管理者が紙の申告書から写す。保存すると計算し直す
 *   mode="self" : 本人が自分の画面で入れる。下書き保存と「会社に出す」。会社が決める欄（過不足を入れる月・
 *                 退職者の扱い・摘要）は出さない
 *
 * 本人から受け取った申告書（扶養控除等申告書・基礎控除申告書 兼 配偶者控除等申告書 兼 所得金額調整控除申告書 兼
 * 特定親族特別控除申告書・保険料控除申告書・住宅借入金等特別控除申告書）と、前の勤務先の源泉徴収票の数字を写す。
 * 保存するとサーバーで計算し直し、下に結果が出る。送るときに欄を 1 つの JSON にまとめる。
 */

import { useActionState, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { BirthDateField } from '@/components/birth-date-field'
import {
  DISABILITIES,
  DISABILITY_LABELS,
  WIDOW_KINDS,
  WIDOW_LABELS,
  type YearEndDeclaration,
} from '@/modules/payroll/domain/year-end'
import { saveYearEndAction } from '@/modules/payroll/year-end-actions'
import { saveOwnYearEndAction } from '@/modules/payroll/year-end-self-actions'
import { IDLE } from '@/modules/shared/action-result'

let nextKey = 1

function Submit({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending || disabled}>
      {pending ? '保存しています…' : '申告内容を保存して計算する'}
    </button>
  )
}

/** 本人の画面: 下書き保存と「会社に出す」 */
function SelfButtons({ disabled, submitted, onIntent }: { disabled: boolean; submitted: boolean; onIntent: (intent: 'draft' | 'submit') => void }) {
  const { pending } = useFormStatus()
  return (
    <div className="button-row">
      <button type="submit" className="button" disabled={pending || disabled} onClick={() => onIntent('submit')}>
        {pending ? '保存しています…' : submitted ? '直した内容で出し直す' : '会社に出す'}
      </button>
      <button type="submit" className="button secondary" disabled={pending || disabled} onClick={() => onIntent('draft')}>
        下書きとして保存
      </button>
    </div>
  )
}

/** 全角の数字・カンマを含む入力を円の整数にする（空は 0） */
function yen(value: FormDataEntryValue | null): number {
  const raw = String(value ?? '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[^0-9]/g, '')
  return raw === '' ? 0 : Number(raw)
}

function str(value: FormDataEntryValue | null): string {
  return String(value ?? '').trim()
}

function MoneyField({ name, label, defaultValue, hint }: { name: string; label: string; defaultValue: number; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type="text"
        inputMode="numeric"
        defaultValue={defaultValue === 0 ? '' : String(defaultValue)}
        placeholder="0"
        style={{ textAlign: 'right' }}
        autoComplete="off"
      />
      {hint !== undefined && <p className="hint">{hint}</p>}
    </div>
  )
}

function DisabilitySelect({ name, defaultValue, self = false }: { name: string; defaultValue: string; self?: boolean }) {
  const options = self ? DISABILITIES.filter((value) => value !== 'special_cohabiting') : DISABILITIES
  return (
    <select id={name} name={name} defaultValue={defaultValue}>
      {options.map((value) => (
        <option key={value} value={value}>
          {DISABILITY_LABELS[value]}
        </option>
      ))}
    </select>
  )
}

export function DeclarationForm({
  memberId,
  year,
  initial,
  finalized,
  retiredInYear,
  mode = 'admin',
  submitted = false,
}: {
  memberId: string
  year: number
  initial: YearEndDeclaration
  /** 直せない（管理者: 確定済み。本人: 会社が取り込み済み） */
  finalized: boolean
  retiredInYear: boolean
  mode?: 'admin' | 'self'
  /** 本人の画面: 一度会社に出したか */
  submitted?: boolean
}) {
  const self = mode === 'self'
  const [state, formAction] = useActionState(self ? saveOwnYearEndAction : saveYearEndAction, IDLE)
  const intent = useRef<'draft' | 'submit'>('submit')
  const [jobs, setJobs] = useState(() => initial.previousJobs.map((job) => ({ key: nextKey++, job })))
  const [relatives, setRelatives] = useState(() => initial.relatives.map((relative) => ({ key: nextKey++, relative })))
  const [hasSpouse, setHasSpouse] = useState(initial.spouse !== null)

  const submit = (formData: FormData): void => {
    const declaration = {
      disability: str(formData.get('self_disability')) || 'none',
      widow: str(formData.get('widow')) || 'none',
      workingStudent: formData.get('working_student') === 'on',
      otherIncome: yen(formData.get('other_income')),
      retireeAdjust: formData.get('retiree_adjust') === 'on',
      applyMonth: Number(str(formData.get('apply_month')) || '12'),
      previousJobs: jobs.map(({ key }) => ({
        payer: str(formData.get(`job_payer_${key}`)),
        address: str(formData.get(`job_address_${key}`)),
        paid: yen(formData.get(`job_paid_${key}`)),
        social: yen(formData.get(`job_social_${key}`)),
        tax: yen(formData.get(`job_tax_${key}`)),
        retiredOn: str(formData.get(`job_retired_${key}`)) || null,
      })),
      spouse: hasSpouse
        ? {
            name: str(formData.get('spouse_name')),
            kana: str(formData.get('spouse_kana')),
            birthDate: str(formData.get('spouse_birth')),
            income: yen(formData.get('spouse_income')),
            disability: str(formData.get('spouse_disability')) || 'none',
            nonResident: formData.get('spouse_abroad') === 'on',
          }
        : null,
      relatives: relatives.map(({ key }) => ({
        name: str(formData.get(`rel_name_${key}`)),
        kana: str(formData.get(`rel_kana_${key}`)),
        relation: str(formData.get(`rel_relation_${key}`)),
        birthDate: str(formData.get(`rel_birth_${key}`)),
        income: yen(formData.get(`rel_income_${key}`)),
        disability: str(formData.get(`rel_disability_${key}`)) || 'none',
        cohabitingParent: formData.get(`rel_parent_${key}`) === 'on',
        nonResident: formData.get(`rel_abroad_${key}`) === 'on',
        nonResidentQualified: formData.get(`rel_qualified_${key}`) === 'on',
      })),
      lifeNew: yen(formData.get('life_new')),
      lifeOld: yen(formData.get('life_old')),
      careMedical: yen(formData.get('care_medical')),
      pensionNew: yen(formData.get('pension_new')),
      pensionOld: yen(formData.get('pension_old')),
      earthquake: yen(formData.get('earthquake')),
      oldLongTerm: yen(formData.get('old_long_term')),
      socialDeclared: yen(formData.get('social_declared')),
      nationalPension: yen(formData.get('national_pension')),
      smallBusiness: yen(formData.get('small_business')),
      housingLoan: yen(formData.get('housing_loan')),
      housingStartedOn: str(formData.get('housing_started')) || null,
      housingBalance: yen(formData.get('housing_balance')),
      note: str(formData.get('note')),
    }
    const data = new FormData()
    data.set('member_id', memberId)
    data.set('year', String(year))
    data.set('declaration', JSON.stringify(declaration))
    if (self) data.set('intent', intent.current)
    formAction(data)
  }

  return (
    <form data-action-status={state.status} action={submit} className="stack">
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}
      {finalized && !self && <p className="notice">確定済みです。直すときは、下の「確定を取り消す」を押してから保存してください。</p>}

      <fieldset className="field" disabled={finalized}>
        <legend>本人</legend>
        <div className="field-row">
          <div className="field">
            <label htmlFor="self_disability">障害者</label>
            <DisabilitySelect name="self_disability" defaultValue={initial.disability} self />
          </div>
          <div className="field">
            <label htmlFor="widow">寡婦・ひとり親</label>
            <select id="widow" name="widow" defaultValue={initial.widow}>
              {WIDOW_KINDS.map((value) => (
                <option key={value} value={value}>
                  {WIDOW_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="choice-group">
          <label className="choice">
            <input type="checkbox" name="working_student" defaultChecked={initial.workingStudent} />
            <span>勤労学生</span>
          </label>
        </div>
        <MoneyField
          name="other_income"
          label="給与以外の所得の見積額（円）"
          defaultValue={initial.otherIncome}
          hint={
            self
              ? '副業・年金・不動産などの所得（収入から経費を引いた額）の 1 年分の見込み。無ければ空のまま。'
              : '基礎控除申告書の「給与所得以外の所得の合計額」。無ければ空のまま。基礎控除・配偶者控除の判定に使います。'
          }
        />
        {retiredInYear && !self && (
          <div className="choice-group">
            <label className="choice">
              <input type="checkbox" name="retiree_adjust" defaultChecked={initial.retireeAdjust} />
              <span>退職したが年末調整をする（死亡退職・12 月の給与の後の退職・本年の給与が 136 万円以下で再就職しない見込み）</span>
            </label>
          </div>
        )}
        <div className="field" hidden={self}>
          <label htmlFor="apply_month">過不足を入れる給与の支払月</label>
          <select id="apply_month" name="apply_month" defaultValue={String(initial.applyMonth)}>
            {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
              <option key={month} value={month}>
                {month}月
              </option>
            ))}
          </select>
          <p className="hint">ふつうは 12 月（その年の最後の給与）。年の途中で退職した人は、最後の給与の月にします。</p>
        </div>
      </fieldset>

      <fieldset className="field" disabled={finalized}>
        <legend>前の勤務先（その年に転職してきた人）</legend>
        <p className="hint">
          {self
            ? 'この年に前の会社で給与をもらった人だけ。前の会社の源泉徴収票の数字を入れ、源泉徴収票そのものは会社に渡してください。'
            : '前の勤務先の源泉徴収票の数字を写します。届くまでは年末調整を待ちます。'}
        </p>
        {jobs.map(({ key, job }, index) => (
          <div key={key} className="stack optional-section">
            <div className="field-row">
              <div className="field">
                <label htmlFor={`job_payer_${key}`}>{index + 1} 社目の支払者の名前</label>
                <input id={`job_payer_${key}`} name={`job_payer_${key}`} type="text" defaultValue={job.payer} maxLength={100} />
              </div>
              <div className="field">
                <label htmlFor={`job_address_${key}`}>支払者の住所</label>
                <input id={`job_address_${key}`} name={`job_address_${key}`} type="text" defaultValue={job.address} maxLength={200} />
              </div>
            </div>
            <div className="field-row">
              <MoneyField name={`job_paid_${key}`} label="支払金額（円）" defaultValue={job.paid} />
              <MoneyField name={`job_social_${key}`} label="社会保険料等の金額（円）" defaultValue={job.social} />
            </div>
            <div className="field-row">
              <MoneyField name={`job_tax_${key}`} label="源泉徴収税額（円）" defaultValue={job.tax} />
              <div className="field">
                <label htmlFor={`job_retired_${key}`}>退職日</label>
                <input id={`job_retired_${key}`} name={`job_retired_${key}`} type="date" defaultValue={job.retiredOn ?? ''} />
              </div>
            </div>
            <p>
              <button type="button" className="button secondary" onClick={() => setJobs(jobs.filter((row) => row.key !== key))}>
                この勤務先を外す
              </button>
            </p>
          </div>
        ))}
        <p>
          <button
            type="button"
            className="button secondary"
            onClick={() => setJobs([...jobs, { key: nextKey++, job: { payer: '', address: '', paid: 0, social: 0, tax: 0, retiredOn: null } }])}
          >
            前の勤務先を足す
          </button>
        </p>
      </fieldset>

      <fieldset className="field" disabled={finalized}>
        <legend>配偶者</legend>
        <div className="choice-group">
          <label className="choice">
            <input type="checkbox" checked={hasSpouse} onChange={(event) => setHasSpouse(event.target.checked)} />
            <span>配偶者控除等申告書に配偶者が書かれている（または、同一生計配偶者がいる）</span>
          </label>
        </div>
        {hasSpouse && (
          <div className="stack">
            <div className="field-row">
              <div className="field">
                <label htmlFor="spouse_name">氏名</label>
                <input id="spouse_name" name="spouse_name" type="text" defaultValue={initial.spouse?.name ?? ''} maxLength={100} />
              </div>
              <div className="field">
                <label htmlFor="spouse_kana">フリガナ</label>
                <input id="spouse_kana" name="spouse_kana" type="text" defaultValue={initial.spouse?.kana ?? ''} maxLength={100} />
              </div>
            </div>
            <div className="field">
              <label id="spouse_birth-label" htmlFor="spouse_birth">
                生年月日
              </label>
              <BirthDateField id="spouse_birth" name="spouse_birth" defaultValue={initial.spouse?.birthDate ?? null} latestYear={year} />
            </div>
            <MoneyField
              name="spouse_income"
              label="配偶者の合計所得金額の見積額（円）"
              defaultValue={initial.spouse?.income ?? 0}
              hint="給与だけなら、給与の収入から給与所得控除（令和8年分は最低 74 万円）を引いた額。申告書の額を写します。"
            />
            <div className="field-row">
              <div className="field">
                <label htmlFor="spouse_disability">障害者</label>
                <DisabilitySelect name="spouse_disability" defaultValue={initial.spouse?.disability ?? 'none'} />
              </div>
              <div className="choice-group" style={{ alignSelf: 'end' }}>
                <label className="choice">
                  <input type="checkbox" name="spouse_abroad" defaultChecked={initial.spouse?.nonResident ?? false} />
                  <span>国外に住んでいる</span>
                </label>
              </div>
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="field" disabled={finalized}>
        <legend>扶養親族・特定親族（16 歳未満の子も入れる）</legend>
        <p className="hint">
          扶養控除等申告書と特定親族特別控除申告書に書かれた人です。16 歳未満の子は控除はありませんが、源泉徴収票の人数と障害者控除・
          生命保険料の特例に使います。区分（一般・特定・老人など）は生年月日と所得から自動で決めます。
        </p>
        {relatives.map(({ key, relative }, index) => (
          <div key={key} className="stack optional-section">
            <div className="field-row">
              <div className="field">
                <label htmlFor={`rel_name_${key}`}>{index + 1} 人目の氏名</label>
                <input id={`rel_name_${key}`} name={`rel_name_${key}`} type="text" defaultValue={relative.name} maxLength={100} />
              </div>
              <div className="field">
                <label htmlFor={`rel_kana_${key}`}>フリガナ</label>
                <input id={`rel_kana_${key}`} name={`rel_kana_${key}`} type="text" defaultValue={relative.kana} maxLength={100} />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor={`rel_relation_${key}`}>続柄</label>
                <input id={`rel_relation_${key}`} name={`rel_relation_${key}`} type="text" defaultValue={relative.relation} maxLength={20} placeholder="例: 長男" />
              </div>
              <div className="field">
                <label id={`rel_birth_${key}-label`} htmlFor={`rel_birth_${key}`}>
                  生年月日
                </label>
                <BirthDateField id={`rel_birth_${key}`} name={`rel_birth_${key}`} defaultValue={relative.birthDate === '' ? null : relative.birthDate} latestYear={year} />
              </div>
            </div>
            <div className="field-row">
              <MoneyField name={`rel_income_${key}`} label="合計所得金額の見積額（円）" defaultValue={relative.income} />
              <div className="field">
                <label htmlFor={`rel_disability_${key}`}>障害者</label>
                <DisabilitySelect name={`rel_disability_${key}`} defaultValue={relative.disability} />
              </div>
            </div>
            <div className="choice-group">
              <label className="choice">
                <input type="checkbox" name={`rel_parent_${key}`} defaultChecked={relative.cohabitingParent} />
                <span>同居老親等（本人か配偶者の父母・祖父母で、70 歳以上で同居）</span>
              </label>
              <label className="choice">
                <input type="checkbox" name={`rel_abroad_${key}`} defaultChecked={relative.nonResident} />
                <span>国外に住んでいる</span>
              </label>
              <label className="choice">
                <input type="checkbox" name={`rel_qualified_${key}`} defaultChecked={relative.nonResidentQualified} />
                <span>（国外に住む 30〜69 歳）留学・障害者・38 万円以上の送金のどれかに当たる</span>
              </label>
            </div>
            <p>
              <button type="button" className="button secondary" onClick={() => setRelatives(relatives.filter((row) => row.key !== key))}>
                この人を外す
              </button>
            </p>
          </div>
        ))}
        <p>
          <button
            type="button"
            className="button secondary"
            onClick={() =>
              setRelatives([
                ...relatives,
                {
                  key: nextKey++,
                  relative: {
                    name: '',
                    kana: '',
                    relation: '',
                    birthDate: '',
                    income: 0,
                    disability: 'none',
                    cohabitingParent: false,
                    nonResident: false,
                    nonResidentQualified: false,
                  },
                },
              ])
            }
          >
            家族を足す
          </button>
        </p>
      </fieldset>

      <fieldset className="field" disabled={finalized}>
        <legend>保険料控除申告書</legend>
        <p className="hint">
          {self
            ? '保険会社などから届いた控除証明書の額（1 年分。剰余金・割戻金を引いた額）を入れます。控除額は自動で計算します。証明書は会社に渡してください。'
            : 'それぞれ 1 年間に払った額の合計（剰余金・割戻金を引いた額）を写します。控除額はここで計算します。'}
        </p>
        <div className="field-row">
          <MoneyField name="life_new" label="一般の生命保険料（新）" defaultValue={initial.lifeNew} />
          <MoneyField name="life_old" label="一般の生命保険料（旧）" defaultValue={initial.lifeOld} />
        </div>
        <div className="field-row">
          <MoneyField name="care_medical" label="介護医療保険料" defaultValue={initial.careMedical} />
          <MoneyField name="earthquake" label="地震保険料" defaultValue={initial.earthquake} />
        </div>
        <div className="field-row">
          <MoneyField name="pension_new" label="個人年金保険料（新）" defaultValue={initial.pensionNew} />
          <MoneyField name="pension_old" label="個人年金保険料（旧）" defaultValue={initial.pensionOld} />
        </div>
        <div className="field-row">
          <MoneyField name="old_long_term" label="旧長期損害保険料" defaultValue={initial.oldLongTerm} />
          <MoneyField
            name="social_declared"
            label="本人が払った社会保険料"
            defaultValue={initial.socialDeclared}
            hint="国民年金・国民健康保険など（給与から引いた分は入れない）"
          />
        </div>
        <div className="field-row">
          <MoneyField name="national_pension" label="うち国民年金保険料等" defaultValue={initial.nationalPension} />
          <MoneyField
            name="small_business"
            label="小規模企業共済等掛金"
            defaultValue={initial.smallBusiness}
            hint="iDeCo・小規模企業共済など（本人が払った分）"
          />
        </div>
      </fieldset>

      <fieldset className="field" disabled={finalized}>
        <legend>住宅借入金等特別控除（2 年目以降の人）</legend>
        <MoneyField
          name="housing_loan"
          label="住宅借入金等特別控除申告書の「控除額」（円）"
          defaultValue={initial.housingLoan}
          hint="申告書で本人が計算した額（100 円未満切り捨て）をそのまま写します。年末残高や上限の計算が正しいかは、申告書と証明書で確かめてください。"
        />
        <div className="field-row">
          <div className="field">
            <label htmlFor="housing_started">居住開始年月日（源泉徴収票に載せる）</label>
            <input id="housing_started" name="housing_started" type="date" defaultValue={initial.housingStartedOn ?? ''} />
          </div>
          <MoneyField name="housing_balance" label="年末残高（源泉徴収票に載せる）" defaultValue={initial.housingBalance} />
        </div>
      </fieldset>

      <fieldset className="field" disabled={finalized} hidden={self}>
        <legend>摘要（源泉徴収票）</legend>
        <textarea name="note" defaultValue={initial.note} maxLength={500} rows={2} />
        <p className="hint">前の勤務先の名前・5 人目以降の扶養親族は自動で入れます。ほかに書くことがあれば入れます。</p>
      </fieldset>

      {self ? (
        <SelfButtons disabled={finalized} submitted={submitted} onIntent={(value) => (intent.current = value)} />
      ) : (
        <Submit disabled={finalized} />
      )}
    </form>
  )
}
