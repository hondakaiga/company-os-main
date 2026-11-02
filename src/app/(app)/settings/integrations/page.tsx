import { redirect } from 'next/navigation'

import { Checkbox, Field, Form, TextInput } from '@/components/form'
import { hasGoogleCredentials, readServiceAccountKey } from '@/lib/google/credentials'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import {
  syncSheetNow,
  testConnections,
  updateGoogleDrive,
  updateGoogleSheets,
} from '@/modules/integrations/actions'
import {
  checkDriveReadiness,
  checkSheetsReadiness,
  describeReadiness,
  INTEGRATION_DESCRIPTIONS,
  INTEGRATION_LABELS,
} from '@/modules/integrations/domain/integration'
import { getIntegrations } from '@/modules/integrations/repository'

export const metadata = { title: '外部連携' }

export default async function IntegrationsPage() {
  const context = await requireMember()

  if (!can(context.access, 'organization.manage')) redirect('/settings/no-permission')

  const integrations = await getIntegrations(context.organizationId)
  const hasCredentials = hasGoogleCredentials()
  // フォルダやスプレッドシートを共有する相手。秘密の値ではない（Google の画面にも出る宛先）。
  // 以前は「サービスアカウントと共有」とだけ書いてあり、宛先を鍵の JSON から探す必要があった（2026-11-01）
  const serviceAccountEmail = readServiceAccountKey()?.clientEmail ?? null

  const driveReadiness = checkDriveReadiness({
    isEnabled: integrations.google_drive.isEnabled,
    hasCredentials,
    config: integrations.google_drive.config,
  })

  const sheetsReadiness = checkSheetsReadiness({
    isEnabled: integrations.google_sheets.isEnabled,
    hasCredentials,
    config: integrations.google_sheets.config,
  })

  return (
    <main>
      <h1>外部連携</h1>

      <p className="muted">
        すべて OFF のままでも Rakumy は完全に動作します。
        連携は保管場所と見え方を変えるだけで、業務の可否には影響しません。
      </p>

      {serviceAccountEmail !== null && (
        <p className="notice">
          Google のフォルダやスプレッドシートは、次のアドレスに<strong>編集者</strong>として共有してください:
          <br />
          <code style={{ userSelect: 'all', overflowWrap: 'anywhere' }}>{serviceAccountEmail}</code>
        </p>
      )}

      {!hasCredentials && (
        <p className="notice error">
          Google のサービスアカウントの鍵が設定されていません。
          Vercel の環境変数 <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> に設定すると、
          下の連携を ON にできるようになります。設定手順は{' '}
          <code>docs/deployment.md</code> を参照してください。
        </p>
      )}

      {/* ── Google Drive ─────────────────────────────────── */}
      <section className="panel">
        <h2>{INTEGRATION_LABELS.google_drive}</h2>
        <p className="muted">{INTEGRATION_DESCRIPTIONS.google_drive}</p>

        <StatusLine
          isEnabled={integrations.google_drive.isEnabled}
          readiness={driveReadiness}
          onLabel="Google Drive に保存しています"
          offLabel="Supabase Storage に保存しています"
        />

        <Form
          action={updateGoogleDrive}
          description="共有ドライブのフォルダを開き、アドレスバーの URL をそのまま貼り付けてください。"
        >
          <Checkbox
            name="is_enabled"
            label="Google Drive に保存する"
            defaultChecked={integrations.google_drive.isEnabled}
          />

          <Field
            label="保存先フォルダ"
            name="root_folder_id"
            hint="共有ドライブ（個人の マイドライブ ではなく）のフォルダを指定し、サービスアカウントを編集者として追加しておいてください。"
          >
            <TextInput
              name="root_folder_id"
              defaultValue={integrations.google_drive.config.root_folder_id}
              placeholder="https://drive.google.com/drive/folders/..."
              hint
            />
          </Field>
        </Form>

        <p className="muted">
          ON にしても、すでに保存済みのファイルは移動しません。
          過去のファイルは元の場所のまま、これまでどおり閲覧できます。
        </p>
      </section>

      {/* ── Google Sheets ────────────────────────────────── */}
      <section className="panel">
        <h2>{INTEGRATION_LABELS.google_sheets}</h2>
        <p className="muted">{INTEGRATION_DESCRIPTIONS.google_sheets}</p>

        <StatusLine
          isEnabled={integrations.google_sheets.isEnabled}
          readiness={sheetsReadiness}
          onLabel="書き出しできます"
          offLabel="書き出しは行いません"
        />

        <Form
          action={updateGoogleSheets}
          description="スプレッドシートを開き、URL をそのまま貼り付けてください。サービスアカウントに編集権限を共有しておく必要があります。"
        >
          <Checkbox
            name="is_enabled"
            label="スプレッドシートへ書き出す"
            defaultChecked={integrations.google_sheets.isEnabled}
          />

          <Field label="書き出し先" name="spreadsheet_id">
            <TextInput
              name="spreadsheet_id"
              defaultValue={integrations.google_sheets.config.spreadsheet_id}
              placeholder="https://docs.google.com/spreadsheets/d/..."
            />
          </Field>

          <Field
            label="シート名"
            name="sheet_name"
            hint="この名前のシートが無ければ自動で作られます。"
          >
            <TextInput
              name="sheet_name"
              defaultValue={integrations.google_sheets.config.sheet_name}
              hint
            />
          </Field>
        </Form>

        <hr />

        <Form action={syncSheetNow} submitLabel="いま書き出す" description="現在の経費をシートに書き出します。シートの内容は消去され、システム側の内容で置き換わります。逆方向（シート → システム）の反映は行いません。">
          <></>
        </Form>
      </section>

      {/* ── 接続確認 ─────────────────────────────────────── */}
      <section className="panel">
        <h2>接続の確認</h2>
        <p className="muted">
          設定を変えずに、いまの設定で実際に Google へ到達できるかを確かめます。
          権限の付け忘れは、この確認で分かります。
        </p>

        <Form action={testConnections} submitLabel="接続を確認する">
          <></>
        </Form>
      </section>
    </main>
  )
}

function StatusLine({
  isEnabled,
  readiness,
  onLabel,
  offLabel,
}: {
  isEnabled: boolean
  readiness: { ready: true } | { ready: false; reason: Parameters<typeof describeReadiness>[0] }
  onLabel: string
  offLabel: string
}) {
  if (readiness.ready) {
    return (
      <p className="notice success">
        現在: ON — {onLabel}
      </p>
    )
  }

  // ON にしたのに使えていない状態は、いちばん気づかれにくい。必ず目立たせる。
  if (isEnabled) {
    return <p className="notice error">現在: ON だが使えません — {describeReadiness(readiness.reason)}</p>
  }

  return <p className="notice">現在: OFF — {offLabel}</p>
}
