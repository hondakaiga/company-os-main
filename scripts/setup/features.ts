/**
 * 契約機能（オプション）のオン・オフを切り替える。
 *
 *   npm run setup:features
 *
 * 2026-10-26 利用者の指示「給与の自動計算はオプションにしたい。ボタンひとつでできる仕組みで、
 * こちらから有無を判断できるようにしたい」。
 *
 *   1. 会社の識別子を入れる（.setup/<識別子>.json から Supabase のプロジェクトと会社を読む）
 *      記録が無い会社（デモなど）は、Supabase のプロジェクトの参照 ID を入れる
 *   2. Supabase のアクセストークンを（画面に出さずに）入れてもらう
 *   3. いまのオン・オフを表示し、切り替えるものを選ぶ
 *
 * 会社設定の画面には出さない（会社が自分でオンにできないようにする）。
 * 切り替えは organization_settings に書くだけで、アプリの作り直しは要らない（次に画面を開いたときから効く）。
 * トークンは保存しない。
 */

import { CONTRACT_FEATURES, type ContractFeature } from '../../src/modules/organizations/contract-features'

import { ask, askSecret, bold, choose, closeInput, info, ok, reportFailure, SetupError, step, yesNo } from './io'
import { isValidSlug } from './lib'
import { loadState, runSql } from './services'

/** SQL の文字列に入れる値（識別子・キーは決まった形だけを通すので、ここでは引用符だけを守る） */
function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

async function main(): Promise<void> {
  console.log(bold('\nRakumy: 契約機能（オプション）を切り替える'))

  const slug = await ask('会社の識別子（記録が無い会社は空のまま Enter）', {
    def: '',
    validate: (v) => (v === '' || isValidSlug(v) ? null : '英小文字・数字・ハイフンで'),
  })
  const hasRecord = slug.length > 0
  const state = hasRecord ? await loadState(slug) : null
  if (hasRecord && state === null) info('この識別子の記録がありません。Supabase のプロジェクトを直接指定します')

  const ref =
    state?.supabaseRef ??
    (await ask('Supabase のプロジェクトの参照 ID（URL の https://<ここ>.supabase.co）', {
      validate: (v) => (/^[a-z0-9]{20}$/.test(v) ? null : '英小文字と数字の 20 文字'),
    }))

  const token = await askSecret('Supabase のアクセストークン', { prefix: 'sbp_' })

  step('会社を確かめる')
  const organizations = await runSql<{ id: string; name: string }>(
    token,
    ref,
    'select id, name from public.organizations where is_active order by created_at',
    '会社の取得',
  )
  if (organizations.length === 0) throw new SetupError('利用中の会社がありません')
  const organization =
    (state?.organizationId !== undefined ? organizations.find((row) => row.id === state.organizationId) : undefined) ??
    (organizations.length === 1
      ? organizations[0]!
      : await choose('どの会社を切り替えますか', organizations, (row) => row.name))
  if (!/^[0-9a-f-]{36}$/.test(organization.id)) throw new SetupError('会社の ID の形が想定と違います')
  ok(organization.name)

  const keys = CONTRACT_FEATURES.map((feature) => literal(feature.key)).join(', ')
  const rows = await runSql<{ key: string; value: unknown }>(
    token,
    ref,
    `select key, value from public.organization_settings where organization_id = ${literal(organization.id)} and key in (${keys})`,
    'いまの設定の取得',
  )
  const isOn = (feature: ContractFeature): boolean => rows.some((row) => row.key === feature.key && row.value === true)

  step('いまの状態')
  for (const feature of CONTRACT_FEATURES) info(`${isOn(feature) ? 'オン ' : 'オフ'}  ${feature.label} … ${feature.description}`)

  const feature = await choose('切り替える機能', CONTRACT_FEATURES, (item) => `${item.label}（いま: ${isOn(item) ? 'オン' : 'オフ'}）`)
  const next = !isOn(feature)
  if (!(await yesNo(`${organization.name} の「${feature.label}」を${next ? 'オン' : 'オフ'}にしますか`, false))) {
    info('何も変えていません')
    return
  }

  step(`${feature.label}を${next ? 'オン' : 'オフ'}にする`)
  await runSql(
    token,
    ref,
    `insert into public.organization_settings (organization_id, key, value)
     values (${literal(organization.id)}, ${literal(feature.key)}, '${next ? 'true' : 'false'}'::jsonb)
     on conflict (organization_id, key) do update set value = excluded.value, updated_at = now()`,
    '設定の保存',
  )
  ok(`${next ? 'オン' : 'オフ'}にしました。アプリの画面を開き直すと反映されます（作り直しは要りません）`)
}

main()
  .catch((error: unknown) => {
    reportFailure(error, 'npm run setup:features')
    process.exitCode = 1
  })
  .finally(() => closeInput())
