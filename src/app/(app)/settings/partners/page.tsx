import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Checkbox, Field, Form, Select, TextArea, TextInput } from '@/components/form'
import { partnersMasterEnabled } from '@/modules/organizations/settings'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { createPartner, editPartner } from '@/modules/partners/actions'
import { listPartners, listPaymentTerms, type Partner } from '@/modules/partners/repository'

export const metadata = { title: '取引先' }

export default async function PartnersPage({
  searchParams,
}: {
  /** edit … 直す取引先の ID。一覧の取引先名から開く（2026-11-01）。以前は登録した後に直す画面が無かった */
  searchParams: Promise<{ edit?: string }>
}) {
  const { edit } = await searchParams
  const context = await requireMember()
  // 請求書を止めた会社では出さない（実績のクライアントに取引先を使う会社は残す。2026-11-12）
  if (!partnersMasterEnabled(context.settings)) redirect('/settings/no-permission')
  if (!can(context.access, 'master.partners')) redirect('/settings/no-permission')

  const [partners, paymentTerms] = await Promise.all([
    listPartners(context.organizationId),
    listPaymentTerms(context.organizationId),
  ])

  const knownCategories = Object.keys(context.settings.file_categories)
  const editing = edit === undefined ? undefined : partners.find((partner) => partner.id === edit)

  const paymentTermOptions = [
    { value: '', label: '未設定（翌月末）' },
    ...paymentTerms
      .filter((term) => term.isActive)
      .map((term) => ({ value: term.id, label: term.label })),
  ]

  return (
    <main>
      <h1>取引先</h1>

      <p className="muted">
        請求書の請求先と、経費・受領請求書の支払先を同じマスタで管理します。
        区分は、請求書 PDF の保存フォルダを自動で決めるために使います。
      </p>

      {knownCategories.length === 0 && (
        <p className="notice">
          ファイル区分がまだ設定されていません。会社設定の「ファイル区分」で
          「区分=フォルダ名」を登録すると、請求書 PDF の保存先が自動で決まるようになります。
        </p>
      )}

      {editing !== undefined && (
        <section className="panel" id="edit">
          <h2>取引先を直す: {editing.name}</h2>
          <p className="muted">
            直した内容は、これから作る請求書から使われます（送り先・CC・支払サイトなど）。作成済みの請求書は変わりません。
          </p>
          <Form action={editPartner} submitLabel="保存する">
            <input type="hidden" name="partner_id" value={editing.id} />
            <PartnerFields partner={editing} knownCategories={knownCategories} paymentTermOptions={paymentTermOptions} />
          </Form>
          <p>
            <Link href="/settings/partners">やめる（取引先の一覧へ）</Link>
          </p>
        </section>
      )}

      <section className="panel">
        <h2>取引先を追加する</h2>
        <Form action={createPartner} submitLabel="追加する">
          <PartnerFields knownCategories={knownCategories} paymentTermOptions={paymentTermOptions} />
        </Form>
      </section>

      <section className="panel">
        <h2>登録済みの取引先（{partners.length} 件）</h2>
        {partners.length > 0 && <p className="muted">取引先名を押すと、送り先・支払サイトなどを直せます。</p>}

        {partners.length === 0 ? (
          <p className="muted">まだ登録されていません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>取引先名</th>
                  <th>区分</th>
                  <th>宛先</th>
                  <th>支払サイト</th>
                  <th>用途</th>
                </tr>
              </thead>
              <tbody>
                {partners.map((partner) => {
                  const term = paymentTerms.find((item) => item.id === partner.paymentTermId)
                  const unknownCategory =
                    partner.category !== null && !knownCategories.includes(partner.category)

                  return (
                    <tr key={partner.id}>
                      <td>
                        <Link href={`/settings/partners?edit=${partner.id}#edit`}>{partner.name}</Link>
                        {partner.kana !== null && <div className="muted">{partner.kana}</div>}
                      </td>
                      <td>
                        {partner.category ?? '—'}
                        {unknownCategory && (
                          <div className="warning">
                            会社設定に無い区分です。PDF は未分類フォルダに保存されます。
                          </div>
                        )}
                      </td>
                      <td>
                        {partner.email ?? '—'}
                        {partner.ccEmails.length > 0 && <div className="muted">CC: {partner.ccEmails.join(', ')}</div>}
                        {partner.contactName !== null && (
                          <div className="muted">
                            {partner.contactName} {partner.honorific ?? '様'}
                          </div>
                        )}
                      </td>
                      <td>{term?.label ?? '未設定（翌月末）'}</td>
                      <td>
                        {partner.isCustomer && <span className="badge">請求先</span>}
                        {partner.isVendor && <span className="badge">支払先</span>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  )
}

/**
 * 取引先の入力欄。追加と修正で同じものを使う（2026-11-01）。
 * 修正のときは、いまの内容を初期値にする。
 */
function PartnerFields({
  partner,
  knownCategories,
  paymentTermOptions,
}: {
  partner?: Partner
  knownCategories: readonly string[]
  paymentTermOptions: ReadonlyArray<{ value: string; label: string }>
}) {
  return (
    <>
          <Field label="取引先名" name="name" required>
            <TextInput name="name" required placeholder="株式会社サンプル" defaultValue={partner?.name} />
          </Field>

          <Field label="よみがな" name="kana">
            <TextInput name="kana" defaultValue={partner?.kana} />
          </Field>

          <Field
            label="区分"
            name="category"
            hint={
              knownCategories.length > 0
                ? `会社設定で登録済みの区分: ${knownCategories.join(' / ')}`
                : '会社設定の「ファイル区分」で登録した区分名を入力します。'
            }
          >
            <TextInput name="category" hint placeholder="売上" defaultValue={partner?.category} />
          </Field>

          <Field label="部署" name="department" hint="請求書の宛名に使います。">
            <TextInput name="department" hint defaultValue={partner?.department} />
          </Field>

          <Field
            label="担当者名"
            name="contact_name"
            hint="敬称は一番下に記載された宛名に付きます。担当者名があれば担当者に「様」、なければ部署に「御中」が付きます。"
          >
            <TextInput name="contact_name" hint defaultValue={partner?.contactName} />
          </Field>

          <Field
            label="敬称"
            name="honorific"
            hint="宛名の一番下の行に付きます。「自動」は担当者名があれば様、なければ御中です。"
          >
            <Select
              name="honorific"
              defaultValue={partner?.honorific}
              options={[
                { value: '', label: '自動' },
                { value: '御中', label: '御中' },
                { value: '様', label: '様' },
              ]}
            />
          </Field>

          <Field label="メールアドレス" name="email" hint="請求書の送信先になります。">
            <TextInput name="email" type="email" hint defaultValue={partner?.email} />
          </Field>

          <Field label="CC" name="cc_emails" hint="請求書を送るときの CC の初期値です。複数あるときはカンマで区切ります。">
            <TextInput
              name="cc_emails"
              hint
              placeholder="a@example.co.jp, b@example.co.jp"
              defaultValue={partner?.ccEmails.join(', ')}
            />
          </Field>

          <Field label="住所" name="address">
            <TextInput name="address" defaultValue={partner?.address} />
          </Field>

          <Field label="電話番号" name="tel">
            <TextInput name="tel" type="tel" defaultValue={partner?.tel} />
          </Field>

          <Field
            label="先方の登録番号"
            name="invoice_registration_number"
            hint="受領した請求書が適格請求書かを確認するために保持します。"
          >
            <TextInput
              name="invoice_registration_number"
              placeholder="T1234567890123"
              hint
              defaultValue={partner?.invoiceRegistrationNumber}
            />
          </Field>

          <Field
            label="支払サイト"
            name="payment_term_id"
            hint="請求書の支払期日を空欄で保存したときに、ここから自動計算します。"
          >
            <Select name="payment_term_id" options={paymentTermOptions} defaultValue={partner?.paymentTermId} />
          </Field>

          <Checkbox name="is_customer" label="請求先になる（請求書を発行する相手）" defaultChecked={partner?.isCustomer ?? true} />
          <Checkbox name="is_vendor" label="支払先になる（経費・受領請求書の相手）" defaultChecked={partner?.isVendor ?? false} />

          <Field label="備考" name="note">
            <TextArea name="note" rows={3} defaultValue={partner?.note} />
          </Field>
    </>
  )
}
