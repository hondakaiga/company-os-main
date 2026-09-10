#!/usr/bin/env tsx
/**
 * supabase/migrations/*.sql を 1 つのファイルに連結する。
 *
 *   npm run build:deploy-sql
 *
 * 【なぜ必要か】
 *   Supabase の管理画面（SQL Editor）に貼り付けるだけで環境を作れるようにするため。
 *   PostgreSQL のクライアント（psql）や Supabase CLI をインストールしなくても、
 *   ブラウザだけで新規顧客の環境を立ち上げられる。
 *
 * 【全体を 1 トランザクションにする】
 *   途中で失敗したら何も残らない。中途半端にテーブルだけできた状態を作らない。
 *
 * 【二度実行しても安全にする】
 *   すでに構築済みの環境に対して実行された場合、
 *   最初のチェックで止めて何も変更しない。
 */

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS_DIR = 'supabase/migrations'
const OUTPUT_DIR = 'supabase/deploy'
const OUTPUT_FILE = join(OUTPUT_DIR, 'all-migrations.sql')

/**
 * 確認用のクエリ。これは手書きのファイルで、生成物ではない。
 *
 * 【notice ではなく select で返す理由】
 *   Supabase の SQL Editor は RAISE NOTICE を画面に出さない。
 *   結果が「表」で返るものだけが見える。
 *   そのため、貼り付けた人が成否を判断できるよう、最後に select を実行する。
 */
const VERIFY_FILE = join(OUTPUT_DIR, 'verify-setup.sql')

const HEADER = `-- =============================================================================
-- all-migrations.sql
--   Supabase の SQL Editor に貼り付けて実行するための、全マイグレーション連結版。
--
-- 【使い方】
--   1. Supabase の管理画面 → 左メニュー SQL Editor → New query
--   2. このファイルの中身を全部コピーして貼り付ける
--   3. Run を押す
--   4. 下に出るメッセージを確認する
--
-- 【このファイルは自動生成です】
--   supabase/migrations/*.sql を連結しただけのものです。手で編集しないでください。
--   マイグレーションを変更したら npm run build:deploy-sql で作り直します。
--
-- 【安全性】
--   全体が 1 つのトランザクションで実行されます。
--   途中で失敗すれば何も残らず、中途半端な状態にはなりません。
--   構築済みの環境に対して実行した場合は、最初のチェックで止まります。
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 実行前チェック
-- -----------------------------------------------------------------------------

do $$
begin
  if exists (
    select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = 'organizations'
  ) then
    raise exception
      'この環境にはすでにテーブルが作られています。実行する必要はありません（何も変更していません）。';
  end if;

  if not exists (select 1 from information_schema.schemata where schema_name = 'auth') then
    raise exception
      'auth スキーマがありません。Supabase のプロジェクトに対して実行してください。';
  end if;
end
$$;
`

const FOOTER = `
-- =============================================================================
-- 完了確認
--
-- 【RLS が付いていなければ中止する】
--   organization_id を持つテーブルに RLS が無いと、他社のデータが見えてしまう。
--   1 つでも漏れていたら、テーブルを作らずに終わらせる。
-- =============================================================================

do $$
declare
  tables_count   integer;
  policies_count integer;
  unprotected    text[];
begin
  select count(*) into tables_count
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r';

  select count(*) into policies_count
    from pg_policies where schemaname = 'public';

  select coalesce(array_agg(c.relname order by c.relname), '{}') into unprotected
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind = 'r'
     and not c.relrowsecurity
     and exists (
       select 1 from information_schema.columns col
        where col.table_schema = 'public'
          and col.table_name = c.relname
          and col.column_name = 'organization_id'
     );

  if array_length(unprotected, 1) is not null then
    raise exception
      'RLS の付いていないテーブルがあります: %。他社にデータが見えるため中止しました。',
      array_to_string(unprotected, ', ');
  end if;

  raise notice '';
  raise notice '=====================================================';
  raise notice ' 完了しました';
  raise notice '   テーブル        : % 個', tables_count;
  raise notice '   RLS ポリシー    : % 個', policies_count;
  raise notice '   組織ごとの分離  : すべて有効';
  raise notice '=====================================================';
  raise notice '';
  raise notice ' 次は Vercel につないでアプリを動かします。';
end
$$;

commit;
`

function main(): void {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()

  if (files.length === 0) {
    console.error(`${MIGRATIONS_DIR} に .sql がありません`)
    process.exit(1)
  }

  const parts: string[] = [HEADER]

  for (const name of files) {
    const body = readFileSync(join(MIGRATIONS_DIR, name), 'utf8')

    parts.push('\n-- ═══════════════════════════════════════════════════════════════════════')
    parts.push(`\n-- ${name}`)
    parts.push('\n-- ═══════════════════════════════════════════════════════════════════════\n\n')
    parts.push(`${body.trimEnd()}\n`)
  }

  parts.push(FOOTER)

  // commit の後に確認クエリを付ける。実行した人が結果を表で見られるようにする。
  parts.push('\n-- ═══════════════════════════════════════════════════════════════════════\n')
  parts.push('-- 確認（下の Results に表が出ます。判定がすべて OK なら成功です）\n')
  parts.push('-- ═══════════════════════════════════════════════════════════════════════\n\n')
  parts.push(readFileSync(VERIFY_FILE, 'utf8').replace(/^--[^\n]*\n|^\n/gm, '').trimStart())

  const output = parts.join('')

  mkdirSync(OUTPUT_DIR, { recursive: true })
  writeFileSync(OUTPUT_FILE, output, 'utf8')

  console.log(`${OUTPUT_FILE} を生成しました`)
  console.log(`  マイグレーション : ${files.length} 件`)
  console.log(`  行数             : ${output.split('\n').length}`)
}

main()
