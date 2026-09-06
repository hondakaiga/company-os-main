-- =============================================================================
-- 000_supabase_stub.sql
--   ローカル検証用の Supabase 互換スタブ。
--
-- 【本番では適用しない】
--   Supabase が提供する auth スキーマ・ロール・auth.uid() を、素の PostgreSQL 上で
--   再現するためのファイル。マイグレーションの構文検証と RLS の統合テストに使う。
--   supabase/migrations には置かず、この test-harness ディレクトリに置く。
-- =============================================================================

-- Supabase の組み込みロール
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

grant usage on schema public to anon, authenticated, service_role;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id                 uuid primary key default gen_random_uuid(),
  email              text unique,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now()
);

-- 現在のリクエストのユーザー ID。
-- Supabase では JWT から取り出すが、ここではセッション変数で差し替える。
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant execute on function auth.uid() to anon, authenticated, service_role;

-- テスト用: 呼び出し元ユーザーを切り替える
create or replace function auth.set_test_user(user_id uuid)
returns void
language sql
as $$
  select set_config('request.jwt.claim.sub', coalesce(user_id::text, ''), false);
$$;
