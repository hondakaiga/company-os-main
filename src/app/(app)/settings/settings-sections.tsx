import Link from 'next/link'

import { Checkbox, Field, Form, Select, TextArea, TextInput } from '@/components/form'
import {
  LINE_AUDIENCE_LABELS,
  LINE_EVENTS,
  LINE_EVENT_SPECS,
} from '@/modules/line/domain/notification'
import {
  updateAuthSettings,
  updateCompanyInfo,
  updateExpenseSettings,
  updateFileCategories,
  updateInvoiceFeature,
  updateInvoiceSettings,
  updateMailSettings,
  updateLineSettings,
  updatePayrollFilingSettings,
  updatePayrollSettings,
  updatePayrollTransferSettings,
  updatePayslipSettings,
  updatePerformanceSettings,
} from '@/modules/organizations/actions'
import {
  EMPLOYMENT_BUSINESSES,
  EMPLOYMENT_BUSINESS_LABELS,
  PREFECTURES,
} from '@/modules/payroll/domain/rates'
import type { OrganizationSettings } from '@/modules/organizations/settings'
import { listToText } from '@/modules/shared/form-data'
import { PayrollRulesStatus } from '@/components/payroll-rules-status'
import { DEFAULT_JOURNAL_ACCOUNTS, JOURNAL_ACCOUNT_KEYS, JOURNAL_ACCOUNT_LABELS } from '@/modules/payroll/domain/totals'
import { readSource } from '@/modules/payroll/domain/zengin'

/**
 * 会社設定の各タブの中身。page.tsx がタブに合わせて 1 つだけ出す。
 * 入力欄の name は保存の処理（organizations/actions.ts）と対応しているので、変えるときは両方を直す。
 */

export interface SettingsMember {
  id: string
  displayName: string | null
  invitedEmail: string
}

export interface SettingsOrganization {
  name: string
  legal_name: string | null
}

/** 長い説明は畳んでおき、知りたい人だけが開く。 */
function More({ children }: { children: React.ReactNode }) {
  return (
    <details className="more-help">
      <summary>詳しい説明</summary>
      <div className="hint">{children}</div>
    </details>
  )
}

/** そのタブに関係する別の画面への近道。 */
function Related({ links }: { links: ReadonlyArray<{ href: string; label: string }> }) {
  return (
    <p className="settings-related">
      <span className="hint">関連する画面:</span>
      {links.map((link) => (
        <Link key={link.href} href={link.href}>
          {link.label}
        </Link>
      ))}
    </p>
  )
}

/* ── 会社 ──────────────────────────────────────────────── */
export function CompanyTab({
  organization,
  settings,
}: {
  organization: SettingsOrganization
  settings: OrganizationSettings
}) {
  return (
    <>
      <section className="panel">
        <h2>会社情報</h2>
        <Form action={updateCompanyInfo} description="請求書 PDF の発行者欄に印字されます。">
          <Field label="会社名" name="name" required>
            <TextInput name="name" defaultValue={organization.name} required />
          </Field>

          <Field label="正式名称" name="legal_name" hint="登記上の名称が会社名と違うときだけ。">
            <TextInput name="legal_name" defaultValue={organization.legal_name} hint />
          </Field>

          <Field
            label="登録番号"
            name="invoice_registration_number"
            hint="インボイスの登録番号。T ＋ 13 桁。"
          >
            <TextInput
              name="invoice_registration_number"
              defaultValue={settings.invoice_registration_number}
              placeholder="T1234567890123"
              hint
            />
          </Field>

          <div className="field-row">
            <Field label="郵便番号" name="postal_code">
              <TextInput name="postal_code" defaultValue={settings.postal_code} />
            </Field>
            <Field label="電話番号" name="tel">
              <TextInput name="tel" type="tel" defaultValue={settings.tel} />
            </Field>
          </div>

          <Field label="住所" name="address">
            <TextInput name="address" defaultValue={settings.address} />
          </Field>

          <Field label="問い合わせ先メール" name="contact_email">
            <TextInput name="contact_email" type="email" defaultValue={settings.contact_email} />
          </Field>
        </Form>
      </section>

      <section className="panel">
        <h2>ログインできるメールドメイン</h2>
        <Form action={updateAuthSettings}>
          <Field
            label="許可するメールドメイン"
            name="allowed_email_domains"
            hint="1 行に 1 件（例: example.co.jp）。空欄なら制限しません。"
          >
            <TextArea
              name="allowed_email_domains"
              rows={2}
              defaultValue={listToText(settings.allowed_email_domains)}
            />
          </Field>
          <More>
            メールアドレスの @ より後ろの部分です。会社のドメインを入れると、個人の Gmail などではログインできなくなります。
            サブドメインも許可されます。ドメインを許可しても、メンバーの登録は別に必要です（登録されていない人は入れません）。
          </More>
        </Form>
      </section>

      <Related
        links={[
          { href: '/settings/bank-accounts', label: '振込先' },
          { href: '/settings/members', label: 'メンバー' },
          { href: '/settings/integrations', label: '外部連携' },
        ]}
      />
    </>
  )
}

/* ── 請求書・メール ───────────────────────────────────── */
export function InvoiceTab({ settings }: { settings: OrganizationSettings }) {
  const fileCategoriesText = Object.entries(settings.file_categories)
    .map(([key, folder]) => `${key}=${folder}`)
    .join('\n')

  return (
    <>
      <section className="panel">
        <h2>請求書を使う</h2>
        <Form action={updateInvoiceFeature}>
          <div className="feature-form">
            <div className="feature-toggle">
              <Checkbox name="invoice_enabled" label="請求書を使う" defaultChecked={settings.invoice_enabled} />
              <p className="hint">
                オフにすると、請求書（発行・未入金）と取引先のメニューが出なくなり、請求書の操作もできなくなります。
                作った請求書・取引先は消えません。オンに戻すと、そのまま使えます。
                {settings.performance_enabled && settings.performance_client_enabled
                  ? ' 実績でクライアントを記録しているため、オフにしても「取引先」は設定に残ります。'
                  : ''}
              </p>
            </div>
          </div>
        </Form>
      </section>

      <section className="panel">
        <h2>請求書</h2>
        <Form action={updateInvoiceSettings}>
          <Field label="消費税の端数処理" name="tax_round" required>
            <Select
              name="tax_round"
              defaultValue={settings.tax_round}
              options={[
                { value: 'round', label: '四捨五入' },
                { value: 'ceil', label: '切り上げ' },
                { value: 'floor', label: '切り捨て' },
              ]}
            />
          </Field>

          <Field
            label="メール件名"
            name="invoice_mail_subject_template"
            hint="{{subject}} → 請求概要、{{company_name}} → 自社名 に置き換わります。"
          >
            <TextInput
              name="invoice_mail_subject_template"
              defaultValue={settings.invoice_mail_subject_template}
              hint
            />
          </Field>

          <Field label="メール本文" name="invoice_mail_body_template">
            <TextArea
              name="invoice_mail_body_template"
              rows={6}
              defaultValue={settings.invoice_mail_body_template}
            />
          </Field>

          <More>
            消費税は税率ごとに合計してから、1 回だけ選んだ方法で端数処理します（行ごとに計算して足す方式はインボイス制度の要件に合わないため使いません）。
            メール本文には金額・請求書番号・支払期限を書きません。詳細は添付の PDF に載ります。
          </More>
        </Form>
      </section>

      <section className="panel">
        <h2>メール</h2>
        <Form action={updateMailSettings}>
          <div className="field-row">
            <Field label="差出人アドレス" name="mail_from_address">
              <TextInput name="mail_from_address" type="email" defaultValue={settings.mail_from_address} />
            </Field>

            <Field label="差出人の表示名" name="mail_from_name">
              <TextInput name="mail_from_name" defaultValue={settings.mail_from_name} />
            </Field>
          </div>

          <Field label="控えの BCC 先" name="mail_bcc" hint="1 行に 1 件。">
            <TextArea name="mail_bcc" rows={2} defaultValue={listToText(settings.mail_bcc)} />
          </Field>

          <Field
            label="障害の通知先"
            name="alert_recipients"
            hint="1 行に 1 件。空だと予約送信などの失敗に誰も気づけません。"
          >
            <TextArea name="alert_recipients" rows={2} defaultValue={listToText(settings.alert_recipients)} />
          </Field>

          <More>
            差出人アドレスが空だと、請求書も給与明細も送れません。差出人アドレスのドメイン（@ の後ろ）は、導入のときに登録したもの以外にしないでください。
            送信ドメインの SPF / DKIM / DMARC が DNS に登録されていないと、迷惑メールに振り分けられます。
          </More>
        </Form>
      </section>

      <section className="panel">
        <h2>ファイル区分</h2>
        <Form action={updateFileCategories}>
          <Field
            label="区分とフォルダ名"
            name="file_categories"
            hint="1 行に 1 件、「区分=フォルダ名」（例: 売上=01_発行_売上）。"
          >
            <TextArea
              name="file_categories"
              rows={3}
              defaultValue={fileCategoriesText}
              placeholder={'売上=01_発行_売上\nアライアンス=02_発行_アライアンス'}
            />
          </Field>
          <More>
            取引先の区分から、請求書 PDF を保存するフォルダを自動で決めます（入力する人に選ばせないため）。使わない会社は空のままで構いません。
          </More>
        </Form>
      </section>

      <Related links={[{ href: '/settings/partners', label: '取引先' }, { href: '/settings/bank-accounts', label: '振込先' }]} />
    </>
  )
}

/* ── 経費 ─────────────────────────────────────────────── */
export function ExpenseTab({ settings }: { settings: OrganizationSettings }) {
  return (
    <>
      <section className="panel">
        <h2>経費・精算</h2>
        <Form action={updateExpenseSettings}>
          <div className="field-row">
            <Field label="月次集計メールの送信日" name="monthly_report_day" hint="1〜28 日。前月分を送ります。">
              <TextInput
                name="monthly_report_day"
                type="number"
                defaultValue={settings.monthly_report_day}
                hint
              />
            </Field>

            <Field
              label="領収書の入力期限（日数）"
              name="receipt_input_limit_days"
              hint="過ぎた申請に警告を出します（止めません）。"
            >
              <TextInput
                name="receipt_input_limit_days"
                type="number"
                defaultValue={settings.receipt_input_limit_days}
                hint
              />
            </Field>
          </div>

          <Field label="月次集計メールの宛先" name="monthly_report_recipients" hint="1 行に 1 件。">
            <TextArea
              name="monthly_report_recipients"
              rows={2}
              defaultValue={listToText(settings.monthly_report_recipients)}
            />
          </Field>

          <Checkbox
            name="allow_self_approval"
            label="自分の経費を自分で承認できるようにする"
            defaultChecked={settings.allow_self_approval}
          />

          <Checkbox
            name="expense_category_enabled"
            label="経費の分類を「勘定科目」として扱う（申請時に必須）"
            defaultChecked={settings.expense_category_enabled}
          />

          <More>
            <strong>自己承認</strong>: 管理者が 1 人しかいない会社では、オンにしないとその人の経費を誰も承認できません。<br />
            <strong>勘定科目として扱う</strong>: オフなら「用途」としてワンタップで選ぶ任意の項目です。税理士から正式な勘定科目での記録を求められている場合だけオンにします。<br />
            <strong>入力期限</strong>: 電子帳簿保存法（スキャナ保存）の入力期間に合わせるためのものです。
          </More>
        </Form>
      </section>

      <Related links={[{ href: '/settings/categories', label: '経費の分類' }]} />
    </>
  )
}

/* ── 実績 ─────────────────────────────────────────────── */
export function PerformanceTab({ settings }: { settings: OrganizationSettings }) {
  return (
    <>
      <section className="panel">
        <h2>実績管理</h2>
        <Form action={updatePerformanceSettings}>
          <div className="feature-form">
            <div className="feature-toggle">
              <Checkbox
                name="performance_enabled"
                label="実績管理を使う"
                defaultChecked={settings.performance_enabled}
              />
              <p className="hint">事業ごとの件数を記録して生産性を集計します。オンにするとメニューに「実績」が出ます。</p>
            </div>

            <div className="feature-sub stack">
              <Checkbox
                name="performance_transport_input"
                label="実績の登録と一緒に交通費も入れる"
                defaultChecked={settings.performance_transport_input}
              />
              <Checkbox
                name="performance_client_enabled"
                label="実績にクライアント（発注元）も記録する"
                defaultChecked={settings.performance_client_enabled}
              />
              {/* 店舗の実績（052・ADR 0039） */}
              <Checkbox
                name="performance_store_reports_enabled"
                label="店舗の実績を入れる（実績の登録に「店舗の実績」の欄。誰でも入れられる）"
                defaultChecked={settings.performance_store_reports_enabled}
              />
              <p className="hint">
                店舗（現場）ごとに 1 日の件数を入れます。同じ店舗・同じ日は、あとから入れた数字で上書きします。
                「全体」の店舗別は、この数字で集計します（個人の実績の合計は使いません）。
              </p>
              {/* 希望休（050・ADR 0037。Vertex の 049・ADR 0035） */}
              <Checkbox
                name="performance_leave_request_enabled"
                label="希望休の申請を使う"
                defaultChecked={settings.performance_leave_request_enabled}
              />
              <Field
                label="希望休の締め切り（前月の何日まで）"
                name="performance_leave_request_deadline_day"
                hint="例: 20 と入れると、12 月の希望休は 11 月 20 日まで出せます。空なら締め切りなし。承認・却下するのは、役職で「希望休に対応する」を付けた人とオーナーです。"
              >
                <TextInput
                  name="performance_leave_request_deadline_day"
                  type="number"
                  placeholder="20"
                  defaultValue={settings.performance_leave_request_deadline_day}
                  hint
                />
              </Field>
              {/* 集計の区切り（ADR 0029）。使わない方のタブ（内訳・週次）と、全体の画面の月の欄が出なくなる */}
              <fieldset className="field">
                <legend>集計の区切り（少なくとも一方）</legend>
                <div className="choice-row">
                  <Checkbox
                    name="performance_monthly_view"
                    label="月次（月ごと）"
                    defaultChecked={settings.performance_monthly_view}
                  />
                  <Checkbox
                    name="performance_weekly_view"
                    label="週次（現場ごとの週）"
                    defaultChecked={settings.performance_weekly_view}
                  />
                </div>
                <p className="hint">
                  月次を外すと「内訳」のタブと、「全体」の月の数字・推移・社員別が出なくなります。週次を外すと「週次」のタブが出なくなります。
                  登録済みの実績はどちらでも変わりません。
                </p>
              </fieldset>
              <Field
                label="全体の画面で、事業をまとめて見るタブの名前"
                name="performance_overview_label"
                hint="事業が 2 つ以上あるとき、実績 →「全体」のいちばん左に出るタブです（20 文字まで）。事業ごとのタブの名前は、実績のマスタの「事業の名前」です。"
              >
                <TextInput
                  name="performance_overview_label"
                  defaultValue={settings.performance_overview_label}
                  placeholder="全事業"
                  hint
                />
              </Field>
              <More>
                <strong>交通費も入れる</strong>: 実績の登録画面（稼働ありのとき）に金額と区間の欄が出て、前回の値が初めから入ります。
                登録した時点でその日の交通費として申請されます（承認・精算は経費の交通費と同じ）。入れ忘れた日や、備考を付けたい日は 経費 →「交通費」で入れます。<br />
                <strong>クライアント</strong>: 仕事の発注元（委託元）ごとにも集計したい会社だけオンにします。明細ごとにクライアントの選択が必須になり、
                「内訳」の画面にクライアント別の表が出ます。クライアントは「取引先」から選びます（獲得したお客様のことではありません）。
              </More>
            </div>
          </div>
        </Form>
      </section>

      {settings.performance_enabled && (
        <Related
          links={[
            { href: '/settings/performance', label: '実績のマスタ（事業・項目・現場）' },
            { href: '/performance/submission-settings', label: '提出設定' },
          ]}
        />
      )}
    </>
  )
}

/* ── 給与 ─────────────────────────────────────────────── */
export function PayrollTab({ settings }: { settings: OrganizationSettings }) {
  return (
    <>
      <section className="panel">
        <h2>給与明細</h2>
        <Form action={updatePayslipSettings}>
          <div className="feature-form">
            <div className="feature-toggle">
              <Checkbox
                name="payslip_enabled"
                label="給与明細を使う"
                defaultChecked={settings.payslip_enabled}
              />
              <p className="hint">
                雇用の方に給与明細書、業務委託の方に支払明細書を発行します。オンにすると上のメニューに「給与明細」が出ます。
              </p>
            </div>

            <div className="feature-sub">
              <Checkbox
                name="payroll_bonus_enabled"
                label="賞与の明細を使う（オプション）"
                defaultChecked={settings.payroll_bonus_enabled}
              />
              <p className="hint">
                オンにすると、雇用の方に毎月の給与とは別の「賞与明細書」を作れます。賞与の社会保険料・所得税も計算します。
              </p>
            </div>

            <div className="feature-sub">
              <Checkbox
                name="payroll_year_end_self_service"
                label="年末調整の申告を社員の画面から受け付ける（オプション）"
                defaultChecked={settings.payroll_year_end_self_service}
              />
              <p className="hint">
                オンにすると、雇用の方が「給与明細」の画面から扶養・保険料などの申告を入れて会社に出せます。源泉徴収票を画面で受け取ることへの同意もそこで取ります。
                オフのままでも、紙の申告書を管理者が写して年末調整ができます。
              </p>
            </div>
          </div>
        </Form>
      </section>

      {settings.payslip_enabled && (
        <section className="panel">
          <h2>給与計算の前提</h2>
          <Form
            action={updatePayrollSettings}
            description="明細の「総額から計算」で使います。個人の設定は 給与明細 →「個人」で入れます。"
          >
            <div className="payroll-insurer stack">
              <Field label="健康保険" name="payroll_insurer">
                <Select
                  name="payroll_insurer"
                  defaultValue={settings.payroll_health_rate_percent !== null ? 'union' : 'kyokai'}
                  options={[
                    { value: 'kyokai', label: '協会けんぽ' },
                    { value: 'union', label: '健康保険組合' },
                  ]}
                />
              </Field>

              <div className="kyokai-only">
                <Field
                  label="協会けんぽの都道府県"
                  name="payroll_prefecture"
                  hint="会社（社会保険の適用事業所）の都道府県。住所ではありません。別の都道府県の事業所で加入している人は、給与明細 →「個人」で変えられます。"
                >
                  <Select
                    name="payroll_prefecture"
                    defaultValue={settings.payroll_prefecture ?? ''}
                    options={[
                      { value: '', label: '選んでください' },
                      ...PREFECTURES.map(([value, label]) => ({ value, label })),
                    ]}
                  />
                </Field>
              </div>

              <div className="union-only field-row">
                <Field
                  label="健康保険料率（%）"
                  name="payroll_health_rate_percent"
                  hint="会社と本人の合計。例: 9.2"
                >
                  <TextInput
                    name="payroll_health_rate_percent"
                    defaultValue={settings.payroll_health_rate_percent}
                    placeholder="9.2"
                    hint
                  />
                </Field>
                <Field
                  label="介護保険料率（%）"
                  name="payroll_care_rate_percent"
                  hint="会社と本人の合計。例: 1.6"
                >
                  <TextInput
                    name="payroll_care_rate_percent"
                    defaultValue={settings.payroll_care_rate_percent}
                    placeholder="1.6"
                    hint
                  />
                </Field>
                <Field
                  label="うち会社負担の健康保険料率（%）"
                  name="payroll_health_employer_rate_percent"
                  hint="折半でない組合だけ。例: 5.5（空なら折半）"
                >
                  <TextInput
                    name="payroll_health_employer_rate_percent"
                    defaultValue={settings.payroll_health_employer_rate_percent}
                    placeholder=""
                    hint
                  />
                </Field>
              </div>
            </div>

            <div className="field-row">
              <Field label="雇用保険の事業の種類" name="payroll_employment_business">
                <Select
                  name="payroll_employment_business"
                  defaultValue={settings.payroll_employment_business}
                  options={EMPLOYMENT_BUSINESSES.map((value) => ({
                    value,
                    label: EMPLOYMENT_BUSINESS_LABELS[value],
                  }))}
                />
              </Field>
              <Field label="社会保険料を引く月" name="payroll_social_collection">
                <Select
                  name="payroll_social_collection"
                  defaultValue={settings.payroll_social_collection}
                  options={[
                    { value: 'next_month', label: '翌月徴収（前月分を引く）' },
                    { value: 'same_month', label: '当月徴収（その月の分を引く）' },
                  ]}
                />
              </Field>
            </div>

            <Field
              label="労災保険率（1000 分の）"
              name="payroll_workers_comp_rate_permille"
              hint="事業の種類で決まる率（労働保険の年度更新の申告書に書いてある率）。例: 3。入れると「集計・納付」に会社負担の労働保険料の見込みが出ます。"
            >
              <TextInput
                name="payroll_workers_comp_rate_permille"
                defaultValue={settings.payroll_workers_comp_rate_permille}
                placeholder="3"
                hint
              />
            </Field>

            <More>
              多くの会社は翌月徴収です（例: 5 月に払う給与から 4 月分の保険料を引く）。
            </More>
          </Form>
          <PayrollRulesStatus />
        </section>
      )}

      {settings.payslip_enabled && (
        <section className="panel">
          <h2>納付と仕訳</h2>
          <Form
            action={updatePayrollFilingSettings}
            description="給与明細 →「集計・納付」の納める期限と、給与仕訳の CSV の勘定科目に使います。"
          >
            <div className="stack">
              <Checkbox
                name="payroll_withholding_special_due"
                label="源泉所得税の納期の特例を受けている"
                defaultChecked={settings.payroll_withholding_special_due}
              />
              <p className="hint">
                税務署の承認を受けた会社（給与を払う人が常に 10 人未満）だけです。1〜6 月分を 7 月 10 日、7〜12 月分を翌年 1 月 20 日にまとめて納めます。
              </p>
              <Checkbox
                name="payroll_resident_special_due"
                label="住民税の納期の特例を受けている"
                defaultChecked={settings.payroll_resident_special_due}
              />
              <p className="hint">
                市区町村の承認を受けた会社だけです。6〜11 月分を 12 月 10 日、12〜翌 5 月分を 6 月 10 日にまとめて納めます。
              </p>
            </div>

            <h3>給与仕訳の勘定科目</h3>
            <p className="hint">
              会計ソフトで使っている名前に合わせてください。空にすると、一般的な名前（給料手当・預り金など）に戻ります。
            </p>
            <div className="field-row">
              {JOURNAL_ACCOUNT_KEYS.map((key) => (
                <Field key={key} label={JOURNAL_ACCOUNT_LABELS[key]} name={`journal_${key}`}>
                  <TextInput
                    name={`journal_${key}`}
                    defaultValue={settings.payroll_journal_accounts[key] ?? DEFAULT_JOURNAL_ACCOUNTS[key]}
                    placeholder={DEFAULT_JOURNAL_ACCOUNTS[key]}
                  />
                </Field>
              ))}
            </div>
          </Form>
        </section>
      )}

      {settings.payslip_enabled && (
        <PayrollTransferSection settings={settings} />
      )}

      {settings.payslip_enabled && (
        <Related
          links={[
            { href: '/payslips/people', label: '給与明細 → 個人' },
            { href: '/payslips/totals', label: '給与明細 → 集計・納付' },
          ]}
        />
      )}
    </>
  )
}

/** 給与の振込元（全銀形式の振込データ。041） */
function PayrollTransferSection({ settings }: { settings: OrganizationSettings }) {
  const source = readSource(settings.payroll_transfer_source)
  return (
    <section className="panel">
      <h2>給与の振込元</h2>
      <Form
        action={updatePayrollTransferSettings}
        description="給与明細 →「月ごと」で作る振込データ（全銀形式）のヘッダーに入ります。ネットバンキングの「給与振込」か「総合振込」のファイル取り込みで使います。"
      >
        <div className="field-row">
          <Field label="振込の種類" name="transfer_transferType">
            <Select
              name="transfer_transferType"
              defaultValue={source?.transferType ?? 'salary'}
              options={[
                { value: 'salary', label: '給与振込（銀行との契約が要る）' },
                { value: 'general', label: '総合振込' },
              ]}
            />
          </Field>
          <Field label="委託者コード（依頼人コード・10 桁）" name="transfer_requesterCode" hint="銀行から届いた番号">
            <TextInput name="transfer_requesterCode" defaultValue={source?.requesterCode ?? ''} placeholder="1234567890" hint />
          </Field>
        </div>
        <Field label="依頼人名（カナ）" name="transfer_requesterName" hint="銀行に届けている名前。例: カ）サンプル">
          <TextInput name="transfer_requesterName" defaultValue={source?.requesterName ?? ''} hint />
        </Field>
        <div className="field-row">
          <Field label="銀行コード（4 桁）" name="transfer_bankCode">
            <TextInput name="transfer_bankCode" defaultValue={source?.bankCode ?? ''} placeholder="0001" />
          </Field>
          <Field label="銀行名（カナ）" name="transfer_bankName">
            <TextInput name="transfer_bankName" defaultValue={source?.bankName ?? ''} placeholder="ミズホ" />
          </Field>
        </div>
        <div className="field-row">
          <Field label="支店コード（3 桁）" name="transfer_branchCode">
            <TextInput name="transfer_branchCode" defaultValue={source?.branchCode ?? ''} placeholder="001" />
          </Field>
          <Field label="支店名（カナ）" name="transfer_branchName">
            <TextInput name="transfer_branchName" defaultValue={source?.branchName ?? ''} placeholder="トウキョウエイギョウブ" />
          </Field>
        </div>
        <div className="field-row">
          <Field label="預金の種類" name="transfer_accountType">
            <Select
              name="transfer_accountType"
              defaultValue={source?.accountType ?? 'ordinary'}
              options={[
                { value: 'ordinary', label: '普通' },
                { value: 'checking', label: '当座' },
              ]}
            />
          </Field>
          <Field label="口座番号（7 桁まで）" name="transfer_accountNumber">
            <TextInput name="transfer_accountNumber" defaultValue={source?.accountNumber ?? ''} />
          </Field>
        </div>
        <More>
          カナはひらがな・全角で入れても、保存するときに振込データで使える半角カナに直します（小さい「ッ」「ャ」などは大きい字になります）。
          漢字は使えません。すべての欄を空にして保存すると、振込元の設定を消します。
        </More>
      </Form>
    </section>
  )
}

/* ── LINE ─────────────────────────────────────────────── */
export function LineTab({ settings, members }: { settings: OrganizationSettings; members: ReadonlyArray<SettingsMember> }) {
  const nameOf = new Map(members.map((member) => [member.id, member.displayName ?? member.invitedEmail]))

  return (
    <>
      <section className="panel">
        <h2>LINE 通知</h2>
        <Form action={updateLineSettings}>
          <div className="feature-form">
            <div className="feature-toggle">
              <Checkbox name="line_enabled" label="LINE 通知を使う" defaultChecked={settings.line_enabled} />
              <p className="hint">公式アカウントから本人の LINE へ通知します（メールも今までどおり届きます）。</p>
            </div>

            <div className="feature-sub stack">
              <fieldset className="field">
                <legend>通知する出来事</legend>
                <p className="hint">無料プランは月 200 通まで。必要なものだけに絞ってください。</p>
                <div className="line-events">
                  {LINE_EVENTS.map((event) => {
                    const spec = LINE_EVENT_SPECS[event]
                    const named = (settings.line_event_recipients[event] ?? []).filter((id) => nameOf.has(id))
                    return (
                      <div key={event} className="line-event">
                        <div className="field checkbox">
                          <input
                            id={`line_event_${event}`}
                            name="line_notify_events"
                            type="checkbox"
                            value={event}
                            defaultChecked={settings.line_notify_events.includes(event)}
                          />
                          <label htmlFor={`line_event_${event}`} title={spec.description}>
                            {spec.label}
                            <span className="hint">（{LINE_AUDIENCE_LABELS[spec.audience]}へ）</span>
                          </label>
                        </div>

                        {spec.audience !== 'self' && (
                          <details className="line-recipients">
                            <summary>
                              宛先:{' '}
                              {named.length === 0
                                ? '管理者・オーナー全員'
                                : named.map((id) => nameOf.get(id)).join('、')}
                            </summary>
                            <p className="hint">誰も選ばなければ、管理者・オーナー全員に届きます。</p>
                            <div className="choice-group">
                              {members.map((member) => (
                                <label key={member.id} className="choice">
                                  <input
                                    type="checkbox"
                                    name={`line_recipients_${event}`}
                                    value={member.id}
                                    defaultChecked={named.includes(member.id)}
                                  />
                                  <span>{member.displayName ?? member.invitedEmail}</span>
                                </label>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                    )
                  })}
                </div>
              </fieldset>

              <div className="field-row">
                <Field
                  label="実績のお知らせの時刻"
                  name="performance_daily_notice_hour"
                  hint="未提出の人への催促と、管理者への提出状況を、この時刻に 1 日 1 回送ります（初めは 22 時）。"
                >
                  <Select
                    name="performance_daily_notice_hour"
                    defaultValue={String(settings.performance_daily_notice_hour)}
                    options={Array.from({ length: 24 }, (_, hour) => ({
                      value: String(hour),
                      label: `${hour}:00`,
                    }))}
                  />
                </Field>

                <Field label="1 か月に送ってよい通数" name="line_monthly_quota">
                  <TextInput
                    name="line_monthly_quota"
                    type="number"
                    defaultValue={String(settings.line_monthly_quota)}
                    placeholder="200"
                  />
                </Field>
              </div>

              <Field label="友だち追加の URL" name="line_add_friend_url">
                <TextInput
                  name="line_add_friend_url"
                  defaultValue={settings.line_add_friend_url}
                  placeholder="https://line.me/R/ti/p/@xxxxxxx"
                />
              </Field>

              <Checkbox
                name="line_login_enabled"
                label="LINE でログインできるようにする"
                defaultChecked={settings.line_login_enabled}
              />

              <Field label="LIFF ID" name="line_liff_id" hint="「LINE 連携」の画面で LIFF アプリを作ると自動で入ります。">
                <TextInput
                  name="line_liff_id"
                  defaultValue={settings.line_liff_id}
                  placeholder="1234567890-AbCdEfGh"
                  hint
                />
              </Field>

              <More>
                <strong>本人宛の通知</strong>（経費の承認・差し戻し、精算、給与明細、実績の未提出）は宛先を変えられません。他人へ回せる余地を作らないためです。<br />
                <strong>お知らせの時刻</strong>: その日の提出状況（管理者へ）と未提出の催促（本人へ）を、この時刻に 1 回だけ送ります。
                初めは 22 時です。会社に合わせて好きな時刻に変えられます（1 日 1 回だけ送ります）。<br />
                <strong>通数</strong>: この数に達したら送信をやめ、記録だけ残します。有料プランに変えたら上げてください。<br />
                <strong>友だち追加の URL</strong>: LINE公式アカウントマネージャーの「友だち追加ガイド」で確認できます。<br />
                <strong>LINE でログイン</strong>: 連携を済ませた人が LINE でログインできます。LINE の中から開いたときはログイン画面を通らずに開きます。
                別途、Vercel の環境変数に LINE_CHANNEL_SECRET と LINE_CHANNEL_ACCESS_TOKEN の登録が必要です。
              </More>
            </div>
          </div>
        </Form>
      </section>

      {settings.line_enabled && <Related links={[{ href: '/settings/line', label: 'LINE 連携（準備の状況・リッチメニュー）' }]} />}
    </>
  )
}
