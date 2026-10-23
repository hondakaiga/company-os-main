import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Checkbox, Field, Form, Select, TextArea, TextInput } from '@/components/form'
import {
  LINE_AUDIENCE_LABELS,
  LINE_EVENTS,
  LINE_EVENT_SPECS,
} from '@/modules/line/domain/notification'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  updateAuthSettings,
  updateCompanyInfo,
  updateExpenseSettings,
  updateFileCategories,
  updateInvoiceSettings,
  updateMailSettings,
  updateLineSettings,
  updatePayrollSettings,
  updatePayslipSettings,
  updatePerformanceSettings,
} from '@/modules/organizations/actions'
import {
  EMPLOYMENT_BUSINESSES,
  EMPLOYMENT_BUSINESS_LABELS,
  PREFECTURES,
} from '@/modules/payroll/domain/rates'
import { listMembers } from '@/modules/members/repository'
import { getOrganization, getSettings } from '@/modules/organizations/repository'
import { listToText } from '@/modules/shared/form-data'

export const metadata = { title: '会社設定 | Company OS' }

export default async function SettingsPage() {
  const context = await requireMember()

  // 組織設定は owner のみ。RLS でも守られるが、画面に出さないほうが親切。
  if (!can(context.role, 'organization.manage')) redirect('/settings/no-permission')

  const [organization, { settings, warnings }, members] = await Promise.all([
    getOrganization(context.organizationId),
    getSettings(context.organizationId),
    // LINE の「出来事ごとの宛先」で選ぶため
    listMembers(context.organizationId),
  ])

  const fileCategoriesText = Object.entries(settings.file_categories)
    .map(([key, folder]) => `${key}=${folder}`)
    .join('\n')

  return (
    <main>
      <h1>会社設定</h1>

      <p className="muted">
        ここで設定した値は DB に保存され、請求書 PDF・メール・集計に使われます。
        コードには一切書かれていないため、別の会社でも同じシステムをそのまま使えます。
      </p>

      {warnings.length > 0 && (
        <ul className="notice error">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}

      {/* ── 会社情報 ─────────────────────────────────────── */}
      <section className="panel">
        <h2>会社情報</h2>
        <Form action={updateCompanyInfo} description="請求書 PDF の発行者欄に印字されます。">
          <Field label="会社名" name="name" required>
            <TextInput name="name" defaultValue={organization.name} required />
          </Field>

          <Field label="正式名称" name="legal_name" hint="登記上の名称が通称と異なる場合に入力します。">
            <TextInput name="legal_name" defaultValue={organization.legal_name} hint />
          </Field>

          <Field
            label="登録番号"
            name="invoice_registration_number"
            hint="インボイス制度の必須項目です。T に続く 13 桁（例: T1234567890123）。"
          >
            <TextInput
              name="invoice_registration_number"
              defaultValue={settings.invoice_registration_number}
              placeholder="T1234567890123"
              hint
            />
          </Field>

          <Field label="郵便番号" name="postal_code">
            <TextInput name="postal_code" defaultValue={settings.postal_code} />
          </Field>

          <Field label="住所" name="address">
            <TextInput name="address" defaultValue={settings.address} />
          </Field>

          <Field label="電話番号" name="tel">
            <TextInput name="tel" type="tel" defaultValue={settings.tel} />
          </Field>

          <Field label="問い合わせ先メール" name="contact_email">
            <TextInput name="contact_email" type="email" defaultValue={settings.contact_email} />
          </Field>
        </Form>
      </section>

      {/* ── 振込先 ───────────────────────────────────────── */}
      <section className="panel">
        <h2>振込先</h2>
        <p className="muted">
          振込先は複数登録でき、請求書ごとに選べるため、別の画面で管理します。
          会社設定を書き換えなくても、請求書を作るときに口座を選べます。
        </p>
        <p>
          <Link href="/settings/bank-accounts">振込先の管理へ</Link>
        </p>
      </section>

      {/* ── 請求書 ───────────────────────────────────────── */}
      <section className="panel">
        <h2>請求書</h2>
        <Form action={updateInvoiceSettings}>
          <Field
            label="請求書番号の接頭辞"
            name="invoice_number_prefix"
            required
            hint={`「${settings.invoice_number_prefix}-2026-0001」のような番号になります。年の途中で変えると同じ年に別々の接頭辞が混在します。`}
          >
            <TextInput
              name="invoice_number_prefix"
              defaultValue={settings.invoice_number_prefix}
              required
              hint
            />
          </Field>

          <Field
            label="消費税の端数処理"
            name="tax_round"
            required
            hint="税率ごとに集計してから、1 回だけこの方法で端数処理します。行ごとに計算して合算する方式はインボイス制度の要件違反になるため採用していません。"
          >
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
            label="メール件名のテンプレート"
            name="invoice_mail_subject_template"
            hint="{{subject}} は請求概要、{{company_name}} は自社名に置き換わります。"
          >
            <TextInput
              name="invoice_mail_subject_template"
              defaultValue={settings.invoice_mail_subject_template}
              hint
            />
          </Field>

          <Field
            label="メール本文のテンプレート"
            name="invoice_mail_body_template"
            hint="金額・請求書番号・支払期限は本文に書きません。詳細は添付 PDF に記載します。"
          >
            <TextArea
              name="invoice_mail_body_template"
              rows={8}
              defaultValue={settings.invoice_mail_body_template}
            />
          </Field>
        </Form>
      </section>

      {/* ── メール ───────────────────────────────────────── */}
      <section className="panel">
        <h2>メール</h2>
        <Form
          action={updateMailSettings}
          description="送信ドメインの SPF / DKIM / DMARC を DNS に登録していないと、迷惑メールに振り分けられます。"
        >
          <Field label="差出人アドレス" name="mail_from_address">
            <TextInput name="mail_from_address" type="email" defaultValue={settings.mail_from_address} />
          </Field>

          <Field label="差出人の表示名" name="mail_from_name">
            <TextInput name="mail_from_name" defaultValue={settings.mail_from_name} />
          </Field>

          <Field label="控えの BCC 先" name="mail_bcc" hint="1 行に 1 件。送信の控えを残すために設定します。">
            <TextArea name="mail_bcc" rows={3} defaultValue={listToText(settings.mail_bcc)} />
          </Field>

          <Field
            label="受領請求書の転送先"
            name="inbound_address"
            hint="取引先からの請求書メールをこのアドレスへ転送すると、自動で取り込まれます。"
          >
            <TextInput name="inbound_address" type="email" defaultValue={settings.inbound_address} hint />
          </Field>

          <Field
            label="障害の通知先"
            name="alert_recipients"
            hint="1 行に 1 件。予約送信や受領請求書の取込が失敗したときに知らせます。空だと誰も気づけません。"
          >
            <TextArea name="alert_recipients" rows={2} defaultValue={listToText(settings.alert_recipients)} />
          </Field>
        </Form>
      </section>

      {/* ── 経費・精算 ───────────────────────────────────── */}
      <section className="panel">
        <h2>経費・精算</h2>
        <Form action={updateExpenseSettings}>
          <Field label="月次集計メールの送信日" name="monthly_report_day" hint="1〜28 日。前月分を集計して送ります。">
            <TextInput
              name="monthly_report_day"
              type="number"
              defaultValue={settings.monthly_report_day}
              hint
            />
          </Field>

          <Field label="月次集計メールの宛先" name="monthly_report_recipients" hint="1 行に 1 件。">
            <TextArea
              name="monthly_report_recipients"
              rows={3}
              defaultValue={listToText(settings.monthly_report_recipients)}
            />
          </Field>

          <Field
            label="領収書の入力期限（日数）"
            name="receipt_input_limit_days"
            hint="使用日からこの日数を超えた申請に警告を表示します。電子帳簿保存法のスキャナ保存における入力期間の制限に対応するためのものです。"
          >
            <TextInput
              name="receipt_input_limit_days"
              type="number"
              defaultValue={settings.receipt_input_limit_days}
              hint
            />
          </Field>

          <Checkbox
            name="allow_self_approval"
            label="自分が申請した経費を自分で承認できるようにする"
            defaultChecked={settings.allow_self_approval}
          />

          <Checkbox
            name="expense_category_enabled"
            label="経費の分類を「勘定科目」として扱う（申請時に必須にする）"
            defaultChecked={settings.expense_category_enabled}
          />
          <p className="hint">
            off のままなら「用途」としてワンタップで選ぶ任意の項目になります。
            正式な勘定科目での記録を税理士から求められている場合だけ on にしてください。
            分類の中身は「経費の分類」の画面で変更できます。
          </p>
        </Form>
      </section>

      {/* ── 実績管理 ─────────────────────────────────────── */}
      <section className="panel">
        <h2>実績管理</h2>
        <Form action={updatePerformanceSettings}>
          <Checkbox
            name="performance_enabled"
            label="実績管理を使う"
            defaultChecked={settings.performance_enabled}
          />
          <p className="hint">
            携帯販売の実績（キャリアごとの MNP・新規などの件数）を記録し、生産性を集計する機能です。
            この業務がない会社では off のままにしてください。
            on にすると上部メニューに「実績」が出ます。
          </p>
          <Checkbox
            name="performance_transport_input"
            label="実績の登録と一緒に交通費も入れられるようにする"
            defaultChecked={settings.performance_transport_input}
          />
          <p className="hint">
            実績の登録画面（稼働ありのとき）に交通費の欄（金額と区間）が出ます。前回の金額・区間が初めから入ります。
            登録した時点で、その日の交通費として申請されます（承認・精算は経費の交通費と同じです）。
            入れ忘れた日は 実績 →「カレンダー」で日付を押して入れられます。日ごとの確認は「カレンダー」と 経費 →「月次集計」で行います。
          </p>
          <Checkbox
            name="performance_client_enabled"
            label="実績にクライアント（発注元）も記録する"
            defaultChecked={settings.performance_client_enabled}
          />
          <p className="hint">
            実績の標準は「どの現場で・だれが・何件」です。仕事の発注元（委託元）ごとにも集計したい会社だけ on にします。
            on にすると、実績の明細ごとにクライアントの選択が必須になり、キャリア別の画面にクライアント別の表が出ます。
            クライアントは「取引先」に登録した会社から選びます。獲得したお客様のことではありません。
          </p>
        </Form>

        {settings.performance_enabled && (
          <p>
            <Link href="/settings/performance">実績のマスタ（キャリア・現場）へ</Link>
            {' / '}
            <Link href="/performance/submission-settings">提出設定へ</Link>
          </p>
        )}
      </section>

      {/* ── 給与明細 ─────────────────────────────────────── */}
      <section className="panel">
        <h2>給与明細</h2>
        <Form action={updatePayslipSettings}>
          <Checkbox
            name="payslip_enabled"
            label="給与明細を使う"
            defaultChecked={settings.payslip_enabled}
          />
          <p className="hint">
            雇用の方への給与明細と、業務委託の方への支払明細書を発行する機能です。
            on にすると請求書のメニューに「給与明細」が出ます。発行できるのは管理者だけで、
            本人は自分の分だけを見られます。
          </p>
          <Field
            label="明細番号の接頭辞"
            name="payslip_number_prefix"
            hint="請求書とは別の連番になります（例: PAY-2026-0001）。"
          >
            <TextInput
              name="payslip_number_prefix"
              defaultValue={settings.payslip_number_prefix}
              placeholder="PAY"
              hint
            />
          </Field>
        </Form>

        {settings.payslip_enabled && (
          <>
            <h3>給与計算（総額から控除を自動で出す）</h3>
            <Form action={updatePayrollSettings}>
              <p className="hint">
                明細を作る画面の「総額から計算」で使う、会社ごとの前提です。料率（協会けんぽ・雇用保険・
                源泉徴収税額表）は公表値を組み込んであり、年度が変わるたびに更新します。
                人ごとの設定（標準報酬月額・扶養・住民税など）は「給与明細 → 人ごと」で入れます。
              </p>
              <Field label="健康保険" name="payroll_insurer">
                <Select
                  name="payroll_insurer"
                  defaultValue={settings.payroll_health_rate_percent !== null ? 'union' : 'kyokai'}
                  options={[
                    { value: 'kyokai', label: '協会けんぽ' },
                    { value: 'union', label: '健康保険組合（料率を下に入れる）' },
                  ]}
                />
              </Field>
              <Field
                label="協会けんぽの都道府県"
                name="payroll_prefecture"
                hint="協会けんぽの場合。事業所（社会保険の適用事業所）がある都道府県です。"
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
              <Field
                label="健康保険組合の健康保険料率（%・会社と本人の合計）"
                name="payroll_health_rate_percent"
                hint="健康保険組合の場合だけ。例: 9.2"
              >
                <TextInput
                  name="payroll_health_rate_percent"
                  defaultValue={settings.payroll_health_rate_percent}
                  placeholder="9.2"
                  hint
                />
              </Field>
              <Field
                label="健康保険組合の介護保険料率（%・会社と本人の合計）"
                name="payroll_care_rate_percent"
                hint="健康保険組合の場合だけ。例: 1.6"
              >
                <TextInput
                  name="payroll_care_rate_percent"
                  defaultValue={settings.payroll_care_rate_percent}
                  placeholder="1.6"
                  hint
                />
              </Field>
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
              <Field
                label="社会保険料を引く月"
                name="payroll_social_collection"
                hint="多くの会社は翌月徴収です（例: 5 月に払う給与から 4 月分の保険料を引く）。"
              >
                <Select
                  name="payroll_social_collection"
                  defaultValue={settings.payroll_social_collection}
                  options={[
                    { value: 'next_month', label: '翌月徴収（支払月の前月分を引く）' },
                    { value: 'same_month', label: '当月徴収（支払月の分を引く）' },
                  ]}
                />
              </Field>
            </Form>
          </>
        )}
      </section>

      {/* ── LINE 通知 ────────────────────────────────────── */}
      <section className="panel">
        <h2>LINE 通知</h2>
        <Form
          action={updateLineSettings}
          description="公式アカウントから本人の LINE へ通知を送ります。メールは止まりません（LINE は追加の経路です）。"
        >
          <Checkbox
            name="line_enabled"
            label="LINE 通知を使う"
            defaultChecked={settings.line_enabled}
          />
          <p className="hint">
            on にすると設定メニューに「LINE 連携」が出ます。連携は本人が行います。
            別途、Vercel の環境変数に LINE_CHANNEL_SECRET と LINE_CHANNEL_ACCESS_TOKEN
            の登録が必要です。
          </p>

          <fieldset className="field">
            <legend>通知する出来事</legend>
            <p className="hint">
              選んだものだけを送ります。無料プランは月 200 通までなので、必要なものに絞ってください。
            </p>
            <div className="stack">
              {LINE_EVENTS.map((event) => {
                const spec = LINE_EVENT_SPECS[event]
                const named = settings.line_event_recipients[event] ?? []
                return (
                  <div key={event} className="panel" style={{ margin: '8px 0', padding: '12px 14px' }}>
                    <div className="field checkbox">
                      <input
                        id={`line_event_${event}`}
                        name="line_notify_events"
                        type="checkbox"
                        value={event}
                        defaultChecked={settings.line_notify_events.includes(event)}
                      />
                      <label htmlFor={`line_event_${event}`}>
                        {spec.label}（{LINE_AUDIENCE_LABELS[spec.audience]}へ） — {spec.description}
                      </label>
                    </div>

                    {spec.audience !== 'self' && (
                      <div style={{ marginLeft: 24 }}>
                        <p className="hint">
                          宛先（誰も選ばなければ、管理者・オーナー全員に届きます）
                        </p>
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
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <p className="hint">
              本人宛の通知（経費の承認・差し戻し、精算、給与明細）は宛先を変えられません。
              他人へ回せる余地を作らないためです。
            </p>
          </fieldset>

          <Field
            label="実績のお知らせを送る時刻"
            name="performance_daily_notice_hour"
            hint="その日の提出状況（管理者へ）と、未提出の催促（本人へ）を、この時刻に 1 回だけ送ります。注意: Vercel の無料プラン（Hobby）では自動の起動が 1 日 1 回（22 時台）に限られるため、22 時以外を選ぶと送られません。"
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

          <Field
            label="1 か月に送ってよい通数"
            name="line_monthly_quota"
            hint="この数に達したら送信をやめ、記録だけ残します。公式アカウントの無料プラン（コミュニケーション）は月 200 通までです。有料プランに変えたら上げてください。"
          >
            <TextInput
              name="line_monthly_quota"
              type="number"
              defaultValue={String(settings.line_monthly_quota)}
              placeholder="200"
            />
          </Field>

          <Field
            label="友だち追加の URL"
            name="line_add_friend_url"
            hint="連携の案内画面に出します。LINE公式アカウントマネージャーの「友だち追加ガイド」で確認できます（https://line.me/R/ti/p/@xxxxxxx の形）。"
          >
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
          <p className="hint">
            通知の連携を済ませた人が、LINE でログインできるようになります。LINE の中から開いたときは
            ログイン画面を通らずに業務画面が開きます。Google ログインはそのまま使えます。
            準備の手順と状況は「LINE 連携」の画面で確認できます。
          </p>

          <Field
            label="LIFF ID"
            name="line_liff_id"
            hint="LINE の中で開くための ID です。「LINE 連携」の画面の「LIFF アプリを作る」を押すと自動で入ります。手で作った場合だけ貼ってください。"
          >
            <TextInput
              name="line_liff_id"
              defaultValue={settings.line_liff_id}
              placeholder="1234567890-AbCdEfGh"
            />
          </Field>
        </Form>
      </section>

      {/* ── ファイル区分 ─────────────────────────────────── */}
      <section className="panel">
        <h2>ファイル区分</h2>
        <Form
          action={updateFileCategories}
          description="取引先の区分から、請求書 PDF の保存フォルダを自動で決めます。入力者に選ばせないための設定です。"
        >
          <Field
            label="区分とフォルダ名"
            name="file_categories"
            hint="1 行に 1 件、「区分=フォルダ名」の形式で入力します（例: 売上=01_発行_売上）。3 つ以上に増やせます。"
          >
            <TextArea
              name="file_categories"
              rows={5}
              defaultValue={fileCategoriesText}
              placeholder={'売上=01_発行_売上\nアライアンス=02_発行_アライアンス'}
            />
          </Field>
        </Form>
      </section>

      {/* ── 認証 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>認証</h2>
        <Form
          action={updateAuthSettings}
          description="ドメイン制限を設定しても、メンバー登録は別途必要です。登録されていない人は入れません。"
        >
          <Field
            label="許可するメールドメイン"
            name="allowed_email_domains"
            hint="1 行に 1 件（例: example.co.jp）。空欄なら制限しません。サブドメインも許可されます。"
          >
            <TextArea
              name="allowed_email_domains"
              rows={3}
              defaultValue={listToText(settings.allowed_email_domains)}
            />
          </Field>
        </Form>
      </section>
    </main>
  )
}
