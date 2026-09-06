#!/usr/bin/env tsx
/**
 * RLS の設定漏れを検出する。CI で実行し、1 つでも漏れがあればビルドを落とす。
 *
 * 【要件 19-1 への回答】
 *   「1 テーブルでも RLS を有効にし忘れると、他組織のデータが見える」
 *   これは人間のレビューでは必ず漏れる種類のミスなので、機械に検出させる。
 *
 * 使い方:
 *   DATABASE_URL=postgres://... npm run check:rls
 */

import postgres from 'postgres'

const DATABASE_URL = process.env.DATABASE_URL

if (!DATABASE_URL) {
  console.error('DATABASE_URL が設定されていません。')
  console.error('例: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres npm run check:rls')
  process.exit(2)
}

/**
 * organization_id を持たなくてよいテーブル。
 * 新しく追加する場合は、なぜ組織に属さないのかをコメントで説明すること。
 */
const TABLES_WITHOUT_ORGANIZATION_ID = new Set([
  'organizations', // 組織そのもの
  'users', // 認証ユーザーのプロフィール。所属は organization_members が持つ
])

interface Problem {
  severity: 'error' | 'warning'
  message: string
}

async function main(): Promise<void> {
  const sql = postgres(DATABASE_URL!, { max: 1, onnotice: () => {} })
  const problems: Problem[] = []

  try {
    // 1. public スキーマの全テーブルで RLS が有効か
    const withoutRls = await sql<{ relname: string }[]>`
      select c.relname
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'r'
         and not c.relrowsecurity
       order by c.relname
    `
    for (const row of withoutRls) {
      problems.push({ severity: 'error', message: `RLS が有効になっていません: public.${row.relname}` })
    }

    // 2. RLS は有効だがポリシーが 1 つも無いテーブル
    //    （＝誰も読めない。意図的ならホワイトリストに追加すること）
    const withoutPolicy = await sql<{ relname: string }[]>`
      select c.relname
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'r'
         and c.relrowsecurity
         and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
       order by c.relname
    `
    for (const row of withoutPolicy) {
      problems.push({
        severity: 'warning',
        message: `RLS は有効ですがポリシーが 1 つもありません（誰も読めません）: public.${row.relname}`,
      })
    }

    // 3. organization_id を持たないテーブル
    const withoutOrgId = await sql<{ relname: string }[]>`
      select c.relname
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'r'
         and not exists (
           select 1 from information_schema.columns col
            where col.table_schema = 'public'
              and col.table_name = c.relname
              and col.column_name = 'organization_id'
         )
       order by c.relname
    `
    for (const row of withoutOrgId) {
      if (!TABLES_WITHOUT_ORGANIZATION_ID.has(row.relname)) {
        problems.push({
          severity: 'error',
          message:
            `organization_id がありません: public.${row.relname}。` +
            ' マルチテナント分離のため全業務テーブルに必要です（要件 3-4）。',
        })
      }
    }

    // 4. anon に権限が付いているテーブル（未認証ユーザーは何も触れないこと）
    const anonGrants = await sql<{ table_name: string; privilege_type: string }[]>`
      select distinct table_name, privilege_type
        from information_schema.role_table_grants
       where table_schema = 'public' and grantee = 'anon'
       order by table_name
    `
    for (const row of anonGrants) {
      problems.push({
        severity: 'error',
        message: `anon（未認証）に権限が付いています: public.${row.table_name} の ${row.privilege_type}`,
      })
    }

    // 5. 物理削除を禁止すべきテーブルに DELETE 権限が付いていないか（要件 11-2）
    const appendOnly = ['expenses', 'invoices', 'invoice_items', 'settlements', 'settlement_items', 'audit_logs', 'approvals', 'files', 'receipts', 'email_messages', 'email_events', 'received_invoices']
    const deleteGrants = await sql<{ table_name: string; grantee: string }[]>`
      select distinct table_name, grantee
        from information_schema.role_table_grants
       where table_schema = 'public'
         and privilege_type = 'DELETE'
         and grantee in ('anon', 'authenticated')
       order by table_name
    `
    for (const row of deleteGrants) {
      const severity = appendOnly.includes(row.table_name) ? 'error' : 'warning'
      problems.push({
        severity,
        message: `DELETE 権限が付いています: public.${row.table_name} → ${row.grantee}（電子帳簿保存法の要件を確認してください）`,
      })
    }

    // 6. security_invoker でないビュー（作成者権限で RLS を迂回してしまう）
    const unsafeViews = await sql<{ relname: string }[]>`
      select c.relname
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'v'
         and coalesce(
           (select option_value from pg_options_to_table(c.reloptions) where option_name = 'security_invoker'),
           'false'
         ) <> 'true'
       order by c.relname
    `
    for (const row of unsafeViews) {
      problems.push({
        severity: 'error',
        message:
          `ビューに security_invoker が設定されていません: public.${row.relname}。` +
          ' 作成者権限で評価され、RLS による組織分離が無効になります。',
      })
    }

    const tableCount = await sql<{ count: string }[]>`
      select count(*)::text as count
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'
    `

    const errors = problems.filter((p) => p.severity === 'error')
    const warnings = problems.filter((p) => p.severity === 'warning')

    for (const p of warnings) console.warn(`  [warn]  ${p.message}`)
    for (const p of errors) console.error(`  [error] ${p.message}`)

    if (errors.length > 0) {
      console.error(`\nRLS チェック失敗: ${errors.length} 件のエラー（警告 ${warnings.length} 件）`)
      process.exit(1)
    }

    console.log(`RLS チェック合格: ${tableCount[0]?.count ?? '?'} テーブル、警告 ${warnings.length} 件`)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((error: unknown) => {
  console.error('RLS チェックの実行に失敗しました:', error)
  process.exit(2)
})
