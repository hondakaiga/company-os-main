import { redirect } from 'next/navigation'
import Link from 'next/link'

import { Checkbox, Field, Form, TextArea } from '@/components/form'
import { requireCapability, requireMember } from '@/modules/auth/context'
import { uploadReceivedInvoiceAction } from '@/modules/received-invoices/actions'

export const metadata = { title: '受領請求書の登録' }

export default async function NewReceivedInvoicePage() {
  const context = await requireMember()
  // 会社設定で請求書を止めているときは開かない（2026-11-12）
  if (!context.settings.invoice_enabled) redirect('/settings/no-permission')
  requireCapability(context, 'received_invoice.create')

  const inbound = context.settings.inbound_address

  return (
    <main>
      <div className="page-head">
        <h1>受領請求書の登録</h1>
      </div>
      <p>
        <Link href="/received-invoices">← 受領請求書の一覧に戻る</Link>
      </p>

      {inbound !== null && (
        <p className="notice">
          メールで届いた請求書は、そのメールを <strong>{inbound}</strong> に転送するだけで登録されます。
          ここからの登録は、郵送・手渡しの請求書や、転送できなかったものに使ってください。
        </p>
      )}

      <section className="panel">
        <h2>ファイルを選ぶ</h2>
        <Form
          action={uploadReceivedInvoiceAction}
          submitLabel="登録する"
          description="PDF または写真（JPEG・PNG）を選んでください。AI が設定されていれば、発行元・金額・支払期日を読み取って下書きにします。"
        >
          <Field label="請求書のファイル" name="file" required>
            <input id="file" name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required />
          </Field>
          <Checkbox name="from_paper" label="紙で受け取った請求書を撮影・スキャンしたもの" />
          <p className="hint">
            紙の請求書を画像で保存する場合は、電子帳簿保存法（スキャナ保存）の解像度などの要件を確認します。
            要件を満たさない画像は受け付けません（原本を捨てた後では撮り直せないため）。
          </p>
          <Field label="備考（任意）" name="note">
            <TextArea name="note" rows={2} placeholder="例: 9 月分 郵送で受領" />
          </Field>
        </Form>
      </section>
    </main>
  )
}
