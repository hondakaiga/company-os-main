/**
 * 構築ツールがデータベースに送る SQL を、ローカルの PostgreSQL で同じ順番に流して確かめる（本番の前の通し稽古）。
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/setup/rehearse-db.ts
 *
 * Supabase にしか無い仕組み（pg_cron・pg_net・vault）を使う予約送信の SQL は、ここでは書き換えだけを確かめる。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import postgres from 'postgres'
import { failedChecks, fillOrganizationSql, fillScheduledSendingSql, upsertSettingSql } from './lib'

const ROOT = path.resolve(import.meta.dirname, '../..')
const url = process.env.DATABASE_URL
if (url === undefined) throw new Error('DATABASE_URL を設定してください')
const sql = postgres(url, { onnotice: () => {}, max: 1 })
const read = (f: string) => readFile(path.join(ROOT, f), 'utf8')
const run = (q: string) => sql.unsafe(q) as Promise<Array<Record<string, unknown>>>

async function main() {
  await run(await read('supabase/test-harness/000_supabase_stub.sql'))
  // Supabase の保管場所（storage）の最小の代役。本番では Supabase が最初から用意している
  await run(`
    create schema if not exists storage;
    create table if not exists storage.buckets (id text primary key, name text, public boolean default false,
      file_size_limit bigint, allowed_mime_types text[]);
    create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    create or replace function storage.foldername(name text) returns text[] language sql immutable
      as $f$ select string_to_array(name, '/') $f$;
  `)
  const [exists] = await run("select to_regclass('public.organizations') is not null as built")
  console.log('作成前の状態:', exists)
  await run(await read('supabase/deploy/all-migrations.sql'))
  console.log('✔ データベースの作成')
  const rows = await run(await read('supabase/deploy/verify-setup.sql'))
  const failed = failedChecks(rows)
  console.log(failed.length === 0 ? `✔ 確認 ${rows.length} 項目` : `✘ 確認で問題: ${failed.join(' / ')}`)
  const org = fillOrganizationSql(await read('supabase/deploy/create-organization.sql'), {
    slug: 'vertex', name: '株式会社Vertex', legalName: null, ownerEmail: 'vertex11company@gmail.com',
  })
  await run(org)
  const [found] = await run("select id from public.organizations where slug = 'vertex'")
  console.log(found ? '✔ 会社の登録' : '✘ 会社が無い')
  const settings: Array<[string, unknown]> = [
    ['alert_recipients', ['vertex11company@gmail.com']],
    ['performance_enabled', true],
    ['payslip_enabled', true],
    ['line_enabled', false],
    ['mail_from_address', 'invoice@mail.example.com'],
  ]
  await run(settings.map(([k, v]) => upsertSettingSql('vertex', k, v)).join('\n'))
  await run(settings.map(([k, v]) => upsertSettingSql('vertex', k, v)).join('\n')) // 2 回目（再実行）でも壊れない
  const saved = await run("select key, value from public.organization_settings s join public.organizations o on o.id = s.organization_id where o.slug = 'vertex' order by key")
  console.log('✔ 会社設定:', saved.map((r) => `${r.key}=${JSON.stringify(r.value)}`).join(', '))
  const again = await run(await read('supabase/deploy/verify-setup.sql'))
  console.log('再実行時の確認:', failedChecks(again).length === 0 ? '問題なし' : failedChecks(again).join(' / '))
  fillScheduledSendingSql(await read('supabase/deploy/enable-scheduled-sending.sql'), 'https://example.vercel.app', 'x')
  console.log('✔ 予約送信の SQL の書き換え')
  await sql.end()
}
main().catch(async (e) => { console.error('✘', e.message ?? e); await sql.end(); process.exit(1) })
