'use client'

/**
 * 個人の給与計算の設定（管理者）。031・035・036、ADR 0018・0021。
 *
 * 【並べ方】（2026-10-25 利用者の指摘「非居住者などの登録がよくわからない」）
 *   1. 雇用か業務委託か（明細の種類が決まる）
 *   2. 全員に入れる欄（書類から写す値。分からない欄は空のままでよい。計算のときに注意が出る）
 *   3. 当てはまる人だけの欄（役員・非居住者・入退社・休業・通勤・住民税の表など）は畳んでおく
 *   業務委託の方は、登録番号・屋号・源泉徴収の区分だけを出す。
 */

import { useActionState, useState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  GENDERS,
  GENDER_LABELS,
  WITHHOLDING_COLUMNS,
  WITHHOLDING_COLUMN_LABELS,
  type PayrollProfile,
} from '@/modules/payroll/domain/calculate'
import {
  CONTRACT_WITHHOLDINGS,
  CONTRACT_WITHHOLDING_LABELS,
  PREFECTURES,
  STANDARD_MONTHLY_VALUES,
} from '@/modules/payroll/domain/rates'
import { updatePayrollProfileAction } from '@/modules/payroll/actions'
import { EMPLOYMENT_TYPE_LABELS, EMPLOYMENT_TYPES, type EmploymentType } from '@/modules/payslips/domain/payslip'
import { BirthDateField } from '@/components/birth-date-field'
import { IDLE } from '@/modules/shared/action-result'

import { CommuteFields, LeaveEditor, ResidentTaxEditor, StandardHistoryEditor } from './profile-editors'

const YEN = new Intl.NumberFormat('ja-JP')

function Submit() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" className="button" disabled={pending}>
      {pending ? '保存しています…' : '給与の設定を保存する'}
    </button>
  )
}

export function PayrollProfileForm({
  memberId,
  profile,
  companyHealth,
  currentFiscalYear,
}: {
  memberId: string
  profile: PayrollProfile
  /** 会社設定の健康保険（例: 「協会けんぽ 東京都」「健康保険組合」「未設定」） */
  companyHealth: { label: string; union: boolean }
  /** いまの住民税の年度（6 月始まり） */
  currentFiscalYear: number
}) {
  const [state, action] = useActionState(updatePayrollProfileAction, IDLE)
  const [employment, setEmployment] = useState<EmploymentType | ''>(profile.employmentType ?? '')
  const contractor = employment === 'contractor'
  const employee = employment !== 'contractor'
  // 当てはまる人だけの欄に何か入っていれば、最初から開いておく（入っているのに見えないのを避ける）
  const specialInUse =
    profile.isOfficer ||
    profile.nonResident ||
    profile.socialAcquiredOn !== null ||
    profile.socialLostOn !== null ||
    profile.hiredOn !== null ||
    profile.retiredOn !== null ||
    profile.healthPrefecture !== null ||
    profile.commute.method !== 'unset'

  return (
    <form data-action-status={state.status} action={action} className="stack">
      <input type="hidden" name="member_id" value={memberId} />
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <fieldset className="field">
        <legend>雇用か業務委託か</legend>
        <div className="choice-group">
          {EMPLOYMENT_TYPES.map((value) => (
            <label key={value} className="choice">
              <input
                type="radio"
                name="employment_type"
                value={value}
                checked={employment === value}
                onChange={() => setEmployment(value)}
              />
              <span>{EMPLOYMENT_TYPE_LABELS[value]}</span>
            </label>
          ))}
        </div>
        <p className="hint">
          雇用の方には給与明細書（と、会社が使うなら賞与明細書）、業務委託の方には支払明細書を作ります。書式がまったく違うので、先に選んでください。
        </p>
        {employment === '' && (
          <p className="notice error">まだ選ばれていません。選ぶと、明細を作るときの種類が自動で決まります。</p>
        )}
      </fieldset>

      {/* 源泉徴収票・支払調書・賃金台帳に載せる欄（雇用・業務委託の両方。040） */}
      <div className="stack" hidden={employment === ''}>
        <h3>書類に載せる欄</h3>
        <p className="hint">
          {contractor
            ? '支払調書（年に 1 回、税務署に出す書類）に載せます。'
            : '源泉徴収票・給与支払報告書（年末調整のあとに本人・税務署・市区町村へ出す書類）と、賃金台帳に載せます。'}
          マイナンバーはこのアプリには入れません。書類の番号の欄は空けて出すので、提出するときに書き足してください。
        </p>
        <div className="field-row">
          <div className="field">
            <label htmlFor="name_kana">フリガナ</label>
            <input id="name_kana" name="name_kana" type="text" defaultValue={profile.nameKana ?? ''} maxLength={100} autoComplete="off" />
          </div>
          <div className="field" hidden={contractor}>
            <label htmlFor="gender">性別</label>
            <select id="gender" name="gender" defaultValue={profile.gender ?? ''}>
              <option value="">（未登録）</option>
              {GENDERS.map((value) => (
                <option key={value} value={value}>
                  {GENDER_LABELS[value]}
                </option>
              ))}
            </select>
            <p className="hint">賃金台帳に載せる決まりの項目です。</p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="address">住所</label>
          <input id="address" name="address" type="text" defaultValue={profile.address ?? ''} maxLength={200} autoComplete="off" />
          <p className="hint">
            {contractor
              ? '個人の方は住所（事業所の所在地でも構いません）、法人の方は本店の所在地です。'
              : '1 月 1 日に住んでいた住所の市区町村へ、給与支払報告書を出します。引っ越したら直してください。'}
          </p>
        </div>
      </div>

      {/* 隠すだけで消さない（雇用と業務委託を切り替えても、保存で値が消えないように） */}
      <div className="stack" hidden={!employee}>
          <h3>全員に入れる欄</h3>

          <div className="field">
            <label id="birth_date-label" htmlFor="birth_date">
              生年月日
            </label>
            <BirthDateField id="birth_date" name="birth_date" defaultValue={profile.birthDate} />
            <p className="hint">
              介護保険料（40〜64 歳）・厚生年金（70 歳まで）・健康保険（75 歳まで）の判定に使います。オーナー（と、役職で給与を任された人）だけが見られます。
            </p>
          </div>

          <div className="choice-group">
            <label className="choice">
              <input type="checkbox" name="social_insurance" defaultChecked={profile.socialInsurance} />
              <span>社会保険（健康保険・厚生年金）に入っている</span>
            </label>
            <label className="choice">
              <input type="checkbox" name="employment_insurance" defaultChecked={profile.employmentInsurance} />
              <span>雇用保険に入っている</span>
            </label>
          </div>
          <p className="hint">
            社会保険: 正社員や、週 30 時間以上などで会社の健康保険証を使っている人。雇用保険: 週 20 時間以上働く人（役員は入りません）。
          </p>

          <div className="field">
            <label htmlFor="standard_monthly">標準報酬月額</label>
            <select
              id="standard_monthly"
              name="standard_monthly"
              defaultValue={profile.standardMonthly === null ? '' : String(profile.standardMonthly)}
            >
              <option value="">（未登録＝その月の総額から仮に決める）</option>
              {STANDARD_MONTHLY_VALUES.map((value, index) => (
                <option key={value} value={value}>
                  {index + 1} 等級　{YEN.format(value)} 円
                </option>
              ))}
            </select>
            <p className="hint">
              年金事務所から届く「標準報酬決定通知書」（入社時、毎年 9 月の定時決定、随時改定）の健康保険の額です。
            </p>
          </div>

          <fieldset className="field">
            <legend>所得税の欄</legend>
            <div className="choice-group">
              {WITHHOLDING_COLUMNS.map((column) => (
                <label key={column} className="choice">
                  <input
                    type="radio"
                    name="withholding_column"
                    value={column}
                    defaultChecked={profile.withholdingColumn === column}
                  />
                  <span>{WITHHOLDING_COLUMN_LABELS[column]}</span>
                </label>
              ))}
            </div>
            <p className="hint">
              丙欄は、日々雇い入れる人と、2 か月以内の期間を決めて雇う人だけです（期間が 2 か月を超えたら、超えた日から甲欄か乙欄）。
              丙欄の所得税は、明細の勤怠の「出勤日数」で 1 日あたりの額を出して計算します。
            </p>
          </fieldset>

          <div className="field">
            <label htmlFor="dependents">扶養親族等の数</label>
            <input
              id="dependents"
              name="dependents"
              type="text"
              inputMode="numeric"
              defaultValue={profile.dependents}
              style={{ width: '6em' }}
            />
            <p className="hint">
              本人が出した「扶養控除等（異動）申告書」に書いた家族の数です（源泉控除対象配偶者・控除対象扶養親族など。
              本人が障害者・寡婦・ひとり親・勤労学生に当たる場合は、それぞれ 1 人を足します）。
            </p>
          </div>

          <div className="button-row">
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="resident_tax_june">住民税　6 月分（円）</label>
              <input
                id="resident_tax_june"
                name="resident_tax_june"
                type="text"
                inputMode="numeric"
                defaultValue={profile.residentTaxJune}
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor="resident_tax_monthly">住民税　7 月〜翌 5 月分（円）</label>
              <input
                id="resident_tax_monthly"
                name="resident_tax_monthly"
                type="text"
                inputMode="numeric"
                defaultValue={profile.residentTaxMonthly}
              />
            </div>
          </div>
          <p className="hint">
            毎年 5 月ごろ市区町村から届く「特別徴収税額の決定通知書」の額です。本人が自分で納める（普通徴収）なら 0 のままにします。
          </p>
          <div className="field">
            <label htmlFor="resident_city">住民税の納付先（市区町村）</label>
            <input
              id="resident_city"
              name="resident_city"
              type="text"
              defaultValue={profile.residentCity ?? ''}
              maxLength={50}
              placeholder="例: 東京都品川区"
              autoComplete="off"
            />
            <p className="hint">
              決定通知書を出した市区町村です。「住民税の納付一覧」で、市区町村ごとに毎月の納める額をまとめるのに使います。
            </p>
          </div>

          <details className="optional-section" open={specialInUse}>
            <summary>当てはまる人だけ（役員・非居住者・入社や退職・健康保険の都道府県・通勤）</summary>
            <p className="hint">ほとんどの方は、ここは触らずに保存して構いません。</p>

            <div className="choice-group">
              <label className="choice">
                <input type="checkbox" name="is_officer" defaultChecked={profile.isOfficer} />
                <span>役員（社長・取締役など）</span>
              </label>
            </div>
            <p className="hint">
              役員は雇用保険に入れないため、雇用保険料を引きません。部長などを兼ねて労働者として雇用保険に入っている人（兼務役員）はチェックしません。
            </p>

            <div className="choice-group">
              <label className="choice">
                <input type="checkbox" name="non_resident" defaultChecked={profile.nonResident} />
                <span>非居住者（日本に住んでいない人）</span>
              </label>
            </div>
            <p className="hint">
              海外赴任中などで、日本に住所が無く 1 年以上戻る予定も無い人だけです。所得税が一律 20.42% になります。
              日本に住んでいる外国籍の社員は非居住者ではありません。
            </p>

            <div className="field-row">
              <div className="field">
                <label htmlFor="social_acquired_on">社会保険の資格取得日</label>
                <input id="social_acquired_on" name="social_acquired_on" type="date" defaultValue={profile.socialAcquiredOn ?? ''} />
                <p className="hint">月の途中で入社した人など。この日の月の分から保険料がかかります。</p>
              </div>
              <div className="field">
                <label htmlFor="social_lost_on">社会保険の資格喪失日</label>
                <input id="social_lost_on" name="social_lost_on" type="date" defaultValue={profile.socialLostOn ?? ''} />
                <p className="hint">退職日の翌日。この日の月の分からは保険料がかかりません（月末退職なら、その月の分までかかります）。</p>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor="hired_on">入社日</label>
                <input id="hired_on" name="hired_on" type="date" defaultValue={profile.hiredOn ?? ''} />
                <p className="hint">その年に入社した人は、源泉徴収票の「中途就職」の欄に載ります。</p>
              </div>
              <div className="field">
                <label htmlFor="retired_on">退職日</label>
                <input id="retired_on" name="retired_on" type="date" defaultValue={profile.retiredOn ?? ''} />
                <p className="hint">
                  年の途中で辞めた人は年末調整をせず、退職者の源泉徴収票を出します（社会保険の資格喪失日は、この翌日です）。
                </p>
              </div>
            </div>

            <div className="field">
              <label htmlFor="health_prefecture">健康保険の都道府県（協会けんぽ）</label>
              <select id="health_prefecture" name="health_prefecture" defaultValue={profile.healthPrefecture ?? ''}>
                <option value="">会社の設定と同じ（{companyHealth.label}）</option>
                {PREFECTURES.map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
              <p className="hint">
                {companyHealth.union
                  ? '会社が健康保険組合のため、ここは使いません（組合の料率で計算します）。'
                  : '料率は本人の住所ではなく、加入している事業所の都道府県で決まります。別の都道府県の支店などで社会保険に加入している人だけ変えてください（協会けんぽの書類の支部名で確かめられます）。'}
              </p>
            </div>

            <CommuteFields initial={profile.commute} />
          </details>

          {/* 見直しの候補を登録したら、編集欄も新しい履歴で作り直す */}
          <StandardHistoryEditor key={JSON.stringify(profile.standardHistory)} initial={profile.standardHistory} />
          <LeaveEditor initial={profile.leaves} />
          <ResidentTaxEditor
            initial={profile.residentTaxTable}
            june={profile.residentTaxJune}
            monthly={profile.residentTaxMonthly}
            currentFiscalYear={currentFiscalYear}
          />
      </div>

      <div className="stack" hidden={employment === 'employee'}>
          <h3>業務委託（支払明細書）の方</h3>
          <div className="field-row" hidden={!contractor}>
              <div className="field">
                <label htmlFor="registration_number">登録番号（インボイス）</label>
                <input
                  id="registration_number"
                  name="registration_number"
                  type="text"
                  defaultValue={profile.registrationNumber ?? ''}
                  placeholder="T1234567890123"
                  autoComplete="off"
                />
                <p className="hint">
                  適格請求書発行事業者の方だけ。支払明細書に載ります。登録していない方は空のままにします。
                </p>
              </div>
              <div className="field">
                <label htmlFor="trade_name">屋号（任意）</label>
                <input id="trade_name" name="trade_name" type="text" defaultValue={profile.tradeName ?? ''} maxLength={100} />
                <p className="hint">支払明細書の宛名に、名前と一緒に載ります。</p>
              </div>
          </div>
          <fieldset className="field">
            <legend>源泉徴収</legend>
            <div className="choice-group">
              {CONTRACT_WITHHOLDINGS.map((kind) => (
                <label key={kind} className="choice">
                  <input
                    type="radio"
                    name="contract_withholding"
                    value={kind}
                    defaultChecked={profile.contractWithholding === kind}
                  />
                  <span>{CONTRACT_WITHHOLDING_LABELS[kind]}</span>
                </label>
              ))}
            </div>
            <p className="hint">
              源泉徴収が必要かどうかは仕事の内容で決まります（原稿・デザイン・講演・士業の報酬など）。
              販売の業務委託のように対象外のものもあるため、迷ったら税理士に確認してください。
            </p>
          </fieldset>
      </div>

      <Submit />
    </form>
  )
}
