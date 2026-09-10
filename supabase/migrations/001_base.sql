-- =============================================================================
-- 001_base.sql
--   拡張機能・スキーマ・列挙型・共通トリガ関数
--
-- 【この段階では業務テーブルを作らない】
--   すべての業務テーブルが依存する土台だけを定義する。
-- =============================================================================

create extension if not exists "pgcrypto";      -- gen_random_uuid()
create extension if not exists "pg_trgm";       -- 取引先名の部分一致検索

-- アプリ固有の関数を置くスキーマ。public を汚さない。
create schema if not exists app;
comment on schema app is 'Company OS のヘルパー関数。RLS の判定ロジックはすべてここに集約する。';

grant usage on schema app to authenticated, anon, service_role;

-- -----------------------------------------------------------------------------
-- 列挙型
--
-- 【二度実行しても壊れないようにする】
--   PostgreSQL に create type ... if not exists は無いため、
--   すでにある場合を握りつぶす。
--   マイグレーションを貼り直したときに「型が既にある」で止まらないようにするため。
-- -----------------------------------------------------------------------------

-- ロール。階層は app.role_rank() で定義する。
do $$ begin
  create type app.member_role as enum ('viewer', 'member', 'admin', 'owner');
exception when duplicate_object then null;
end $$;

-- 経費のステータス（要件 5-4）
--   approved（承認済み）と settled（返金済み）を必ず分離する。
do $$ begin
  create type app.expense_status as enum (
  'draft',
  'submitted',
  'approved',
  'awaiting_settlement',
  'settled',
  'returned',
  'rejected'
);
exception when duplicate_object then null;
end $$;

-- 支払方法。personal_advance のみが精算対象（要件 5-3）。
do $$ begin
  create type app.payment_method as enum ('personal_advance', 'corporate_card', 'petty_cash');
exception when duplicate_object then null;
end $$;

-- 税率区分。「不明」を許可する（要件 5-3）。
do $$ begin
  create type app.tax_rate_type as enum ('rate_10', 'rate_8', 'exempt', 'unknown');
exception when duplicate_object then null;
end $$;

-- 請求書のステータス（要件 6-1）
--   作成＝送信ではない。必ず承認を経由する。
do $$ begin
  create type app.invoice_status as enum (
  'draft',
  'pending_approval',
  'approved',
  'scheduled',
  'sending',
  'sent',
  'discarded'
);
exception when duplicate_object then null;
end $$;

-- 受領請求書のステータス。AI 抽出だけで paid にはしない（要件 6-8）。
do $$ begin
  create type app.received_invoice_status as enum ('unconfirmed', 'confirmed', 'paid');
exception when duplicate_object then null;
end $$;

-- ファイルの保存先。Supabase Storage と Google Drive を抽象化する。
do $$ begin
  create type app.storage_provider as enum ('supabase', 'google_drive');
exception when duplicate_object then null;
end $$;

-- 承認アクション
do $$ begin
  create type app.approval_action as enum ('approved', 'returned', 'rejected');
exception when duplicate_object then null;
end $$;

-- メール送信のステータス
do $$ begin
  create type app.email_status as enum ('queued', 'sent', 'failed');
exception when duplicate_object then null;
end $$;

-- -----------------------------------------------------------------------------
-- 共通トリガ関数
-- -----------------------------------------------------------------------------

create or replace function app.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function app.set_updated_at is 'updated_at を自動更新する。全業務テーブルの before update に設定する。';

-- 追記のみのテーブル（監査ログ・精算）で更新・削除を拒否する。
-- 権限の REVOKE と併せた二重の防壁。
create or replace function app.reject_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'table % is append-only: % is not permitted (electronic bookkeeping law compliance)',
    tg_table_name, tg_op
    using errcode = 'restrict_violation';
end;
$$;

comment on function app.reject_mutation is
  '電子帳簿保存法の真実性確保（要件 11-2 案 A）のため、更新・削除を拒否する。';

-- -----------------------------------------------------------------------------
-- ロール階層
-- -----------------------------------------------------------------------------

create or replace function app.role_rank(role app.member_role)
returns integer
language sql
immutable
as $$
  select case role
    when 'viewer' then 1
    when 'member' then 2
    when 'admin'  then 3
    when 'owner'  then 4
  end;
$$;

comment on function app.role_rank is 'ロールの強さ。viewer(1) < member(2) < admin(3) < owner(4)。';
