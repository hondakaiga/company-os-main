#!/usr/bin/env tsx
/**
 * 新規顧客の初期データを投入する。
 *
 * 【このスクリプトが要件 18-14 の実体】
 *   「2 社目をコード変更なしで追加できる」ことは、
 *   このスクリプトと管理画面だけで組織が立ち上がることで証明される。
 *
 *   したがって、このファイルに特定の会社名・登録番号・振込先を書いてはならない。
 *   すべて引数か、投入後の管理画面から設定する。
 *
 * 使い方:
 *   DATABASE_URL=postgres://... npx tsx scripts/seed-organization.ts \
 *     --slug "example" \
 *     --name "株式会社サンプル" \
 *     --owner-email "admin@example.co.jp"
 *
 * 冪等です。同じ slug で再実行しても重複しません。
 */

import postgres from 'postgres'

import { STANDARD_PAYMENT_TERMS } from '../src/modules/invoices/domain/due-date'

// -----------------------------------------------------------------------------
// 標準の勘定科目
//   どの会社でも使う一般的な科目のみ。会社固有の科目は管理画面から追加する。
//   ここに特定の会社に固有の科目を足してはならない。
// -----------------------------------------------------------------------------
const STANDARD_EXPENSE_CATEGORIES: ReadonlyArray<{
  code: string
  name: string
  isUnknown?: boolean
}> = [
  { code: 'travel', name: '旅費交通費' },
  { code: 'entertainment', name: '接待交際費' },
  { code: 'meeting', name: '会議費' },
  { code: 'supplies', name: '消耗品費' },
  { code: 'communication', name: '通信費' },
  { code: 'books', name: '新聞図書費' },
  { code: 'outsourcing', name: '外注費' },
  { code: 'advertising', name: '広告宣伝費' },
  { code: 'utilities', name: '水道光熱費' },
  { code: 'dues', name: '諸会費' },
  { code: 'misc', name: '雑費' },
  // 「わからない」は必須。判断に迷う入力者を止めないため（要件 5-3）。
  { code: 'unknown', name: 'わからない', isUnknown: true },
]

interface Options {
  slug: string
  name: string
  ownerEmail: string
  legalName?: string
}

function parseArgs(argv: string[]): Options {
  const get = (flag: string): string | undefined => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }

  const slug = get('--slug')
  const name = get('--name')
  const ownerEmail = get('--owner-email')

  if (!slug || !name || !ownerEmail) {
    console.error(
      'Usage: npx tsx scripts/seed-organization.ts --slug <slug> --name <会社名> --owner-email <メールアドレス> [--legal-name <正式名称>]',
    )
    process.exit(2)
  }

  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) {
    console.error(`slug は英小文字・数字・ハイフンのみ、2〜63 文字です（指定: ${slug}）`)
    process.exit(2)
  }

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail)) {
    console.error(`owner-email の形式が不正です（指定: ${ownerEmail}）`)
    process.exit(2)
  }

  const options: Options = { slug, name, ownerEmail }
  const legalName = get('--legal-name')
  if (legalName) options.legalName = legalName
  return options
}

async function main(): Promise<void> {
  const DATABASE_URL = process.env.DATABASE_URL
  if (!DATABASE_URL) {
    console.error('DATABASE_URL が設定されていません。')
    process.exit(2)
  }

  const options = parseArgs(process.argv.slice(2))
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })

  try {
    await sql.begin(async (tx) => {
      // ── 組織 ────────────────────────────────────────────────
      const [organization] = await tx<{ id: string }[]>`
        insert into public.organizations (slug, name, legal_name)
        values (${options.slug}, ${options.name}, ${options.legalName ?? null})
        on conflict (slug) do update set name = excluded.name
        returning id
      `
      if (!organization) throw new Error('組織の作成に失敗しました')
      const organizationId = organization.id

      // ── 最初の owner（招待状態） ─────────────────────────────
      //   user_id は NULL。本人が Google ログインすると自動で紐付く。
      await tx`
        insert into public.organization_members (organization_id, invited_email, role, display_name)
        values (${organizationId}, ${options.ownerEmail}, 'owner', ${options.ownerEmail})
        on conflict (organization_id, invited_email) do update set role = 'owner'
      `

      // ── 勘定科目 ────────────────────────────────────────────
      for (const [index, category] of STANDARD_EXPENSE_CATEGORIES.entries()) {
        await tx`
          insert into public.expense_categories
            (organization_id, code, name, is_unknown, sort_order)
          values
            (${organizationId}, ${category.code}, ${category.name},
             ${category.isUnknown ?? false}, ${index * 10})
          on conflict (organization_id, code) do nothing
        `
      }

      // ── 支払サイト ──────────────────────────────────────────
      for (const [index, term] of STANDARD_PAYMENT_TERMS.entries()) {
        await tx`
          insert into public.payment_terms (organization_id, code, label, rule, sort_order)
          values (${organizationId}, ${term.code}, ${term.label},
                  ${tx.json(term.rule)}, ${index * 10})
          on conflict (organization_id, code) do nothing
        `
      }

      // ── 承認ワークフロー（Phase 1 は 1 段階） ─────────────────
      const [workflow] = await tx<{ id: string }[]>`
        insert into public.workflows (organization_id, target_type, name)
        values (${organizationId}, 'expense', '経費の標準承認')
        on conflict (organization_id, target_type, name) do update set is_active = true
        returning id
      `
      if (workflow) {
        await tx`
          insert into public.workflow_steps
            (organization_id, workflow_id, step_no, name, required_role)
          values (${organizationId}, ${workflow.id}, 1, '管理者承認', 'admin')
          on conflict (workflow_id, step_no) do nothing
        `
      }

      // ── 連携（既定はすべて OFF） ─────────────────────────────
      //   Google が無くても動くことを既定にする（要件 8-4）。
      for (const provider of ['google_drive', 'google_sheets', 'slack']) {
        await tx`
          insert into public.integrations (organization_id, provider, is_enabled)
          values (${organizationId}, ${provider}, false)
          on conflict (organization_id, provider) do nothing
        `
      }

      // ── 会社設定 ────────────────────────────────────────────
      //   ここでは会社名だけを入れる。登録番号・振込先・端数処理・接頭辞などは
      //   管理画面から設定する。スクリプトに書くとハードコードになる。
      await tx`
        insert into public.organization_settings (organization_id, key, value)
        values (${organizationId}, 'invoice_number_prefix', ${tx.json(options.slug.toUpperCase())})
        on conflict (organization_id, key) do nothing
      `

      console.log(`組織を作成しました: ${options.name} (${options.slug})`)
      console.log(`  organization_id : ${organizationId}`)
      console.log(`  owner           : ${options.ownerEmail}（招待状態）`)
      console.log(`  勘定科目        : ${STANDARD_EXPENSE_CATEGORIES.length} 件`)
      console.log(`  支払サイト      : ${STANDARD_PAYMENT_TERMS.length} 件`)
      console.log('')
      console.log('次にやること:')
      console.log(`  1. ${options.ownerEmail} で Google ログインする`)
      console.log('  2. 管理画面から会社情報・登録番号・振込先・端数処理・請求書番号接頭辞を設定する')
      console.log('  3. 取引先とメンバーを登録する')
      console.log('  4. 必要なら Drive / Sheets 連携を ON にする')
    })
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((error: unknown) => {
  console.error('seed に失敗しました:', error)
  process.exit(1)
})
