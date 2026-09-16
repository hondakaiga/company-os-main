-- =============================================================================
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

-- ═══════════════════════════════════════════════════════════════════════
-- 001_base.sql
-- ═══════════════════════════════════════════════════════════════════════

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

-- ═══════════════════════════════════════════════════════════════════════
-- 002_organizations.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 002_organizations.sql
--   組織・ユーザー・所属・部署・会社設定と、RLS の判定関数
--
-- 【設計の中心】
--   1 環境に 1 組織しか入らない運用だが、スキーマは最初からマルチテナント。
--   全業務テーブルに organization_id を持たせ、RLS で分離する（要件 0-2）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- organizations
-- -----------------------------------------------------------------------------

create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  legal_name  text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint organizations_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$')
);

comment on table public.organizations is '企業。会社名以外の会社固有情報は organization_settings に置く。';
comment on column public.organizations.slug is '受領請求書の転送先アドレス等に使う識別子。';

create trigger organizations_set_updated_at
  before update on public.organizations
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- users（auth.users のプロフィール）
-- -----------------------------------------------------------------------------

create table public.users (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  display_name text,
  avatar_url   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table public.users is 'Supabase Auth のユーザープロフィール。組織への所属は organization_members が持つ。';

create trigger users_set_updated_at
  before update on public.users
  for each row execute function app.set_updated_at();

-- Google ログイン成功時にプロフィールを作成・更新する。
-- 【重要】このトリガはプロフィールを作るだけであり、利用許可は与えない。
--         organization_members に登録がなければ、RLS により何も見えない（要件 4-1）。
create or replace function app.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, email, display_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do update
    set email        = excluded.email,
        display_name = coalesce(excluded.display_name, public.users.display_name),
        avatar_url   = coalesce(excluded.avatar_url, public.users.avatar_url),
        updated_at   = now();

  -- 招待済み（invited_email で登録され、まだ user_id が紐付いていない）メンバーを
  -- このユーザーに紐付ける。招待されていなければ何も起きない。
  update public.organization_members m
     set user_id = new.id,
         updated_at = now()
   where m.user_id is null
     and lower(m.invited_email) = lower(new.email)
     and m.deleted_at is null;

  return new;
end;
$$;

-- 途中で失敗したときに貼り直せるよう、作る前に落とす。
drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created
  after insert or update of email on auth.users
  for each row execute function app.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- departments
-- -----------------------------------------------------------------------------

create table public.departments (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  parent_id       uuid references public.departments (id),
  sort_order      integer not null default 0,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  unique (organization_id, name)
);

create index departments_org_idx on public.departments (organization_id) where deleted_at is null;

create trigger departments_set_updated_at
  before update on public.departments
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- organization_members
-- -----------------------------------------------------------------------------

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid references public.users (id) on delete set null,
  invited_email   text not null,
  display_name    text,
  role            app.member_role not null default 'member',
  department_id   uuid references public.departments (id),
  employee_code   text,
  is_active       boolean not null default true,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 同じ組織に同じメールアドレスを二重登録しない
  unique (organization_id, invited_email),
  -- 同じ組織に同じユーザーを二重登録しない
  unique (organization_id, user_id)
);

comment on table public.organization_members is
  '所属とロール。user_id が NULL の行は「招待済み・未ログイン」。'
  ' 初回 Google ログイン時に invited_email が一致すると user_id が紐付く（要件 4-1）。';

create index organization_members_user_idx
  on public.organization_members (user_id)
  where deleted_at is null and is_active;

create trigger organization_members_set_updated_at
  before update on public.organization_members
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- RLS の判定関数
--
-- 【SECURITY DEFINER である理由】
--   organization_members 自身の RLS ポリシーからこの関数を呼ぶと無限再帰する。
--   SECURITY DEFINER にして RLS を迂回させることで再帰を断ち切る。
--
-- 【呼び出し側は必ず (select ...) で包むこと】
--   ポリシー内で素に呼ぶと行ごとに評価されるが、(select ...) で包むと
--   PostgreSQL が InitPlan として 1 回だけ評価する。
-- -----------------------------------------------------------------------------

create or replace function app.current_user_id()
returns uuid
language sql
stable
as $$
  select auth.uid();
$$;

create or replace function app.is_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
  );
$$;

comment on function app.is_member is '呼び出し元ユーザーが指定組織の有効なメンバーか。RLS の SELECT/INSERT 判定に使う。';

create or replace function app.has_role(org uuid, min_role app.member_role)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
       and app.role_rank(m.role) >= app.role_rank(min_role)
  );
$$;

comment on function app.has_role is '呼び出し元ユーザーが指定組織で min_role 以上の権限を持つか。';

create or replace function app.current_member_id(org uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id
    from public.organization_members m
   where m.organization_id = org
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;
$$;

create or replace function app.member_role_of(org uuid)
returns app.member_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.role
    from public.organization_members m
   where m.organization_id = org
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;
$$;

-- 組織の全データを閲覧できるか。
--   viewer は「閲覧のみ」ロールなので全件を見られる。
--   member は申請者ロールなので自分の分だけ（要件 4-3）。
create or replace function app.can_view_all(org uuid)
returns boolean
language sql
stable
as $$
  select app.member_role_of(org) in ('viewer', 'admin', 'owner');
$$;

comment on function app.can_view_all is
  'viewer / admin / owner は組織の全件を閲覧できる。member は自分の分のみ（要件 4-3）。';

revoke execute on function app.is_member(uuid) from public;
revoke execute on function app.member_role_of(uuid) from public;
revoke execute on function app.can_view_all(uuid) from public;
grant execute on function app.member_role_of(uuid) to authenticated;
grant execute on function app.can_view_all(uuid) to authenticated;
revoke execute on function app.has_role(uuid, app.member_role) from public;
revoke execute on function app.current_member_id(uuid) from public;
grant execute on function app.is_member(uuid) to authenticated;
grant execute on function app.has_role(uuid, app.member_role) to authenticated;
grant execute on function app.current_member_id(uuid) to authenticated;
grant execute on function app.role_rank(app.member_role) to authenticated;

-- -----------------------------------------------------------------------------
-- organization_settings
--   会社固有情報の置き場。コードにハードコードしないための受け皿（要件 0-4）。
-- -----------------------------------------------------------------------------

create table public.organization_settings (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  key             text not null,
  value           jsonb not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.users (id),
  primary key (organization_id, key)
);

comment on table public.organization_settings is
  '会社ごとの設定。key の一覧と型は src/modules/organizations/settings.ts が正本。';

create trigger organization_settings_set_updated_at
  before update on public.organization_settings
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.organizations         enable row level security;
alter table public.users                 enable row level security;
alter table public.departments           enable row level security;
alter table public.organization_members  enable row level security;
alter table public.organization_settings enable row level security;

alter table public.organizations         force row level security;
alter table public.departments           force row level security;
alter table public.organization_members  force row level security;
alter table public.organization_settings force row level security;

-- 既定の権限を剥奪してから、必要なものだけ付与する（default deny）
revoke all on public.organizations, public.users, public.departments,
              public.organization_members, public.organization_settings
  from anon, authenticated;

-- organizations : 自組織のみ閲覧。変更は owner。
grant select on public.organizations to authenticated;
grant update on public.organizations to authenticated;

create policy organizations_select on public.organizations
  for select to authenticated
  using ((select app.is_member(id)));

create policy organizations_update on public.organizations
  for update to authenticated
  using ((select app.has_role(id, 'owner')))
  with check ((select app.is_member(id)));

-- users : 自分自身と、同じ組織のメンバーのプロフィールを閲覧できる。
grant select on public.users to authenticated;
grant update on public.users to authenticated;

create policy users_select_self on public.users
  for select to authenticated
  using (id = (select auth.uid()));

create policy users_select_same_org on public.users
  for select to authenticated
  using (
    exists (
      select 1
        from public.organization_members me
        join public.organization_members other
          on other.organization_id = me.organization_id
       where me.user_id = (select auth.uid())
         and me.is_active and me.deleted_at is null
         and other.user_id = public.users.id
         and other.deleted_at is null
    )
  );

create policy users_update_self on public.users
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- departments : 閲覧は全メンバー、変更は admin 以上。
grant select, insert, update on public.departments to authenticated;

create policy departments_select on public.departments
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy departments_insert on public.departments
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy departments_update on public.departments
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- organization_members : 閲覧は全メンバー、変更は owner のみ（要件 4-3）。
grant select, insert, update on public.organization_members to authenticated;

create policy organization_members_select on public.organization_members
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy organization_members_insert on public.organization_members
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'owner')));

create policy organization_members_update on public.organization_members
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

-- organization_settings : 閲覧は全メンバー、変更は owner のみ。
grant select, insert, update on public.organization_settings to authenticated;

create policy organization_settings_select on public.organization_settings
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy organization_settings_insert on public.organization_settings
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'owner')));

create policy organization_settings_update on public.organization_settings
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

-- DELETE はどのテーブルにも許可しない。ポリシーが無い＝誰も削除できない。

-- ═══════════════════════════════════════════════════════════════════════
-- 003_masters.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 003_masters.sql
--   取引先・支払サイト・勘定科目・ファイル・外部連携
--
-- 【partners を共通化する理由】
--   請求書の請求先と、経費の支払先を同一の取引先マスタで扱う（要件 2-1）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- payment_terms（支払サイト）
-- -----------------------------------------------------------------------------

create table public.payment_terms (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  code            text not null,
  label           text not null,
  -- ルールの型は src/modules/invoices/domain/due-date.ts の PaymentTermRule と対応する
  rule            jsonb not null,
  sort_order      integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  unique (organization_id, code),
  constraint payment_terms_rule_has_type check (rule ? 'type')
);

comment on table public.payment_terms is
  '支払サイト。会社ごとに定義する。計算は modules/invoices/domain/due-date.ts が行う。';

create trigger payment_terms_set_updated_at
  before update on public.payment_terms
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- partners（取引先マスタ）
-- -----------------------------------------------------------------------------

create table public.partners (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  kana            text,
  -- ファイル保存の区分。organization_settings.file_categories でフォルダ名に対応づける。
  -- 区分そのものは自由な文字列にし、会社ごとに 3 つ以上へ増やせるようにする（要件 6-7）。
  category        text,
  department      text,
  contact_name    text,
  email           text,
  postal_code     text,
  address         text,
  tel             text,
  -- 受領請求書側で適格請求書発行事業者かを確認するために保持する
  invoice_registration_number text,
  payment_term_id uuid references public.payment_terms (id),
  is_customer     boolean not null default true,   -- 請求先になりうる
  is_vendor       boolean not null default false,  -- 支払先になりうる
  note            text,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  unique (organization_id, name),
  constraint partners_registration_number_format
    check (invoice_registration_number is null or invoice_registration_number ~ '^T\d{13}$')
);

comment on table public.partners is '取引先マスタ。請求先（is_customer）と支払先（is_vendor）を共用する。';

create index partners_org_idx on public.partners (organization_id) where deleted_at is null;
create index partners_name_trgm_idx on public.partners using gin (name gin_trgm_ops);

create trigger partners_set_updated_at
  before update on public.partners
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- expense_categories（勘定科目）
-- -----------------------------------------------------------------------------

create table public.expense_categories (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  code            text not null,
  name            text not null,
  -- 「わからない」を表す科目。集計時に要確認として警告する（要件 5-3）。
  is_unknown      boolean not null default false,
  sort_order      integer not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  unique (organization_id, code)
);

comment on table public.expense_categories is
  '勘定科目。会社ごとに定義し、経費側は FK で参照する。自由入力を許可しない（要件 5-3）。';

-- 「わからない」科目は組織に 1 つだけ
create unique index expense_categories_single_unknown
  on public.expense_categories (organization_id)
  where is_unknown;

create trigger expense_categories_set_updated_at
  before update on public.expense_categories
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- files（Supabase Storage / Google Drive の抽象化）
-- -----------------------------------------------------------------------------

create table public.files (
  organization_id      uuid not null references public.organizations (id) on delete restrict,
  id                   uuid primary key default gen_random_uuid(),
  provider             app.storage_provider not null,
  bucket               text,
  path                 text,
  google_drive_file_id text,
  filename             text not null,
  mime_type            text not null,
  size_bytes           bigint not null,
  sha256               text,

  -- 電子帳簿保存法（スキャナ保存）のため、画像の仕様を保存する（設計提案書 9-4）
  width_px             integer,
  height_px            integer,
  color_depth          integer,
  is_color             boolean,
  dpi_estimated        integer,
  captured_at          timestamptz,

  uploaded_by          uuid references public.users (id),
  uploaded_at          timestamptz not null default now(),
  created_at           timestamptz not null default now(),

  -- 保存先に応じて必要な列が埋まっていることを保証する
  constraint files_location_present check (
    (provider = 'supabase'     and bucket is not null and path is not null)
    or
    (provider = 'google_drive' and google_drive_file_id is not null)
  )
);

comment on table public.files is
  'ファイルの所在。Drive でフォルダを移動されても google_drive_file_id で追跡できる（要件 8-2）。';

create index files_org_idx on public.files (organization_id);

-- -----------------------------------------------------------------------------
-- integrations（会社ごとの外部連携設定）
-- -----------------------------------------------------------------------------

create table public.integrations (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  provider        text not null,        -- 'google_drive' | 'google_sheets' | 'slack' | 'ai' ...
  is_enabled      boolean not null default false,
  -- 秘密情報を含まない設定のみをここに置く（フォルダ ID・シート ID・モデル名など）
  config          jsonb not null default '{}'::jsonb,
  -- 秘密情報は Supabase Vault に置き、その参照名だけを保持する
  secret_ref      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.users (id),
  unique (organization_id, provider)
);

comment on column public.integrations.secret_ref is
  'Supabase Vault のシークレット名。秘密情報そのものをこのテーブルに保存してはならない。';

create trigger integrations_set_updated_at
  before update on public.integrations
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.payment_terms       enable row level security;
alter table public.partners            enable row level security;
alter table public.expense_categories  enable row level security;
alter table public.files               enable row level security;
alter table public.integrations        enable row level security;

alter table public.payment_terms       force row level security;
alter table public.partners            force row level security;
alter table public.expense_categories  force row level security;
alter table public.files               force row level security;
alter table public.integrations        force row level security;

revoke all on public.payment_terms, public.partners, public.expense_categories,
              public.files, public.integrations
  from anon, authenticated;

-- マスタ（支払サイト・取引先・勘定科目）: 閲覧は全メンバー、変更は admin 以上
grant select, insert, update on public.payment_terms      to authenticated;
grant select, insert, update on public.partners           to authenticated;
grant select, insert, update on public.expense_categories to authenticated;

create policy payment_terms_select on public.payment_terms
  for select to authenticated using ((select app.is_member(organization_id)));
create policy payment_terms_insert on public.payment_terms
  for insert to authenticated with check ((select app.has_role(organization_id, 'admin')));
create policy payment_terms_update on public.payment_terms
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

create policy partners_select on public.partners
  for select to authenticated using ((select app.is_member(organization_id)));
create policy partners_insert on public.partners
  for insert to authenticated with check ((select app.has_role(organization_id, 'admin')));
create policy partners_update on public.partners
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

create policy expense_categories_select on public.expense_categories
  for select to authenticated using ((select app.is_member(organization_id)));
create policy expense_categories_insert on public.expense_categories
  for insert to authenticated with check ((select app.has_role(organization_id, 'admin')));
create policy expense_categories_update on public.expense_categories
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- files : 閲覧は全メンバー、登録は member 以上。更新・削除は禁止（原本性の確保）。
grant select, insert on public.files to authenticated;

create policy files_select on public.files
  for select to authenticated using ((select app.is_member(organization_id)));
create policy files_insert on public.files
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));

-- integrations : owner のみ。秘密情報の参照を含むため閲覧も制限する。
grant select, insert, update on public.integrations to authenticated;

create policy integrations_select on public.integrations
  for select to authenticated using ((select app.has_role(organization_id, 'owner')));
create policy integrations_insert on public.integrations
  for insert to authenticated with check ((select app.has_role(organization_id, 'owner')));
create policy integrations_update on public.integrations
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.has_role(organization_id, 'owner')));

-- ═══════════════════════════════════════════════════════════════════════
-- 004_audit.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 004_audit.sql
--   監査ログ（要件 10-1 / 11-2）
--
-- 【追記のみ】
--   更新・削除を 3 重に禁止する。
--     1. 権限（GRANT）で UPDATE / DELETE を与えない
--     2. RLS ポリシーを作らない
--     3. トリガで例外を投げる（service_role からの操作も止める）
-- =============================================================================

create table public.audit_logs (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              bigint generated always as identity primary key,
  actor_user_id   uuid references public.users (id),
  -- 'invoice.sent' / 'expense.approved' / 'settlement.executed' のような文字列
  action          text not null,
  target_type     text not null,
  target_id       text,
  before          jsonb,
  after           jsonb,
  ip              inet,
  user_agent      text,
  created_at      timestamptz not null default now()
);

comment on table public.audit_logs is
  '監査ログ。追記のみ。誰が・いつ・何を・どう変更したかを記録する（要件 10-1）。';

comment on column public.audit_logs.action is
  '記録必須の操作: 請求書の送信/予約承認/破棄、経費の承認/差戻し/却下、精算の実行、'
  '組織設定の変更、メンバーの追加・削除・ロール変更。';

create index audit_logs_org_created_idx on public.audit_logs (organization_id, created_at desc);
create index audit_logs_target_idx      on public.audit_logs (organization_id, target_type, target_id);
create index audit_logs_actor_idx       on public.audit_logs (organization_id, actor_user_id, created_at desc);

-- 更新・削除を物理的に拒否する
create trigger audit_logs_append_only
  before update or delete on public.audit_logs
  for each row execute function app.reject_mutation();

alter table public.audit_logs enable row level security;
alter table public.audit_logs force row level security;

revoke all on public.audit_logs from anon, authenticated;

-- 閲覧は admin 以上。書き込みはサーバー側（Server Action）から行うため
-- authenticated には INSERT も与えず、service_role 経由で記録する。
grant select on public.audit_logs to authenticated;

create policy audit_logs_select on public.audit_logs
  for select to authenticated
  using ((select app.has_role(organization_id, 'admin')));

-- UPDATE / DELETE のポリシーは作らない（＝誰も変更・削除できない）

-- ═══════════════════════════════════════════════════════════════════════
-- 005_workflow.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 005_workflow.sql
--   承認基盤（経費・請求書・将来の稟議で共用する）
--
-- 【Phase 1 は 1 段階承認】
--   workflow_steps は多段階に拡張できる形で用意するが、
--   Phase 1 では admin 以上による 1 段階承認のみを実装する。
-- =============================================================================

create table public.workflows (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  -- 'expense' | 'invoice' | 将来の 'request' など
  target_type     text not null,
  name            text not null,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, target_type, name)
);

create trigger workflows_set_updated_at
  before update on public.workflows
  for each row execute function app.set_updated_at();

create table public.workflow_steps (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  workflow_id     uuid not null references public.workflows (id) on delete cascade,
  step_no         integer not null,
  name            text not null,
  -- このステップを実行できる最低ロール
  required_role   app.member_role not null default 'admin',
  created_at      timestamptz not null default now(),
  unique (workflow_id, step_no)
);

-- 承認の履歴。target_type / target_id で経費・請求書の双方を指す。
create table public.approvals (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              bigint generated always as identity primary key,
  target_type     text not null,
  target_id       uuid not null,
  step_no         integer not null default 1,
  approver_id     uuid not null references public.organization_members (id),
  action          app.approval_action not null,
  comment         text,
  acted_at        timestamptz not null default now()
);

comment on table public.approvals is '承認・差戻し・却下の履歴。追記のみ。';

create index approvals_target_idx on public.approvals (organization_id, target_type, target_id, acted_at desc);

-- 承認履歴は書き換えない
create trigger approvals_append_only
  before update or delete on public.approvals
  for each row execute function app.reject_mutation();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.workflows      enable row level security;
alter table public.workflow_steps enable row level security;
alter table public.approvals      enable row level security;

alter table public.workflows      force row level security;
alter table public.workflow_steps force row level security;
alter table public.approvals      force row level security;

revoke all on public.workflows, public.workflow_steps, public.approvals
  from anon, authenticated;

grant select, insert, update on public.workflows      to authenticated;
grant select, insert, update on public.workflow_steps to authenticated;
grant select                 on public.approvals      to authenticated;

create policy workflows_select on public.workflows
  for select to authenticated using ((select app.is_member(organization_id)));
create policy workflows_insert on public.workflows
  for insert to authenticated with check ((select app.has_role(organization_id, 'owner')));
create policy workflows_update on public.workflows
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

create policy workflow_steps_select on public.workflow_steps
  for select to authenticated using ((select app.is_member(organization_id)));
create policy workflow_steps_insert on public.workflow_steps
  for insert to authenticated with check ((select app.has_role(organization_id, 'owner')));
create policy workflow_steps_update on public.workflow_steps
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

-- 承認履歴の記録はサーバー側（Server Action）から service_role で行う。
-- クライアントに INSERT を許すと、承認していないのに履歴だけ残せてしまう。
create policy approvals_select on public.approvals
  for select to authenticated using ((select app.is_member(organization_id)));

-- ═══════════════════════════════════════════════════════════════════════
-- 006_expenses.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 006_expenses.sql
--   経費（個人立替管理）
--
-- 【本モジュールの中心価値】
--   approved（承認済み）と settled（返金済み）を分離し、
--   「承認済みだが未返金の立替」を把握できるようにする（要件 5-1 / 5-4）。
-- =============================================================================

create table public.expenses (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- 立替者。組織メンバーから選択するのが基本。
  payer_member_id uuid references public.organization_members (id),
  -- 「その他」で自由入力された立替者（要件 5-3）。
  -- 【設計判断】この場合は精算対象にできない（振込先を特定できないため）。
  --   支払方法は personal_advance 以外を選ばせる運用とし、制約で保証する。
  payer_name_other text,

  used_on         date,                                   -- 空欄なら申請日を使う
  category_id     uuid not null references public.expense_categories (id),
  amount          bigint not null,                        -- 税込・円
  tax_rate_type   app.tax_rate_type not null,
  payment_method  app.payment_method not null,
  description     text not null,
  partner_id      uuid references public.partners (id),
  partner_name_raw text,                                  -- マスタ未登録の店舗名
  has_receipt     boolean not null,
  note            text,

  status          app.expense_status not null default 'draft',
  submitted_at    timestamptz,
  approved_by     uuid references public.organization_members (id),
  approved_at     timestamptz,
  settlement_id   uuid,                                   -- FK は 007 で追加する
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint expenses_amount_positive check (amount > 0),

  -- 立替者はメンバーか自由入力のどちらか一方
  constraint expenses_payer_present check (
    (payer_member_id is not null and payer_name_other is null)
    or
    (payer_member_id is null and payer_name_other is not null)
  ),

  -- 自由入力の立替者は精算対象にできない（振込先を特定できないため）
  constraint expenses_other_payer_not_settleable check (
    payer_name_other is null or payment_method <> 'personal_advance'
  ),

  -- 精算済みなら精算レコードを持ち、そうでなければ持たない
  constraint expenses_settlement_consistent check (
    (status = 'settled' and settlement_id is not null)
    or
    (status <> 'settled' and settlement_id is null)
  )
);

comment on table public.expenses is
  '経費。payment_method = personal_advance のみが精算対象。法人カード・現金は記帳のみ（要件 5-3）。';

comment on column public.expenses.tax_rate_type is
  '「unknown（不明）」を許可する。判断に迷う入力者を止めないため。月次集計で要確認として警告する。';

create index expenses_org_status_idx  on public.expenses (organization_id, status) where deleted_at is null;
create index expenses_payer_idx       on public.expenses (organization_id, payer_member_id, status) where deleted_at is null;
create index expenses_used_on_idx     on public.expenses (organization_id, used_on) where deleted_at is null;
create index expenses_amount_idx      on public.expenses (organization_id, amount) where deleted_at is null;
create index expenses_settlement_idx  on public.expenses (settlement_id) where settlement_id is not null;

create trigger expenses_set_updated_at
  before update on public.expenses
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- receipts（領収書ファイル）
-- -----------------------------------------------------------------------------

create table public.receipts (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  expense_id      uuid not null references public.expenses (id) on delete restrict,
  file_id         uuid not null references public.files (id) on delete restrict,
  -- 表示用の縮小画像。原本は file_id 側にそのまま保存する（再圧縮しない）。
  thumbnail_file_id uuid references public.files (id),
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  unique (expense_id, file_id)
);

comment on table public.receipts is
  '領収書。画像の解像度・カラー情報は files 側に保存する（電子帳簿保存法スキャナ保存対応）。';

create index receipts_expense_idx on public.receipts (expense_id);

-- -----------------------------------------------------------------------------
-- ai_reviews（AI 読取結果）
-- -----------------------------------------------------------------------------

create table public.ai_reviews (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  target_type     text not null,          -- 'expense' | 'received_invoice'
  target_id       uuid not null,
  provider        text not null,          -- 'openai' | 'anthropic'
  model           text not null,
  raw_response    jsonb,
  extracted       jsonb not null,         -- AI が抽出した値
  accepted        jsonb,                  -- 人間が最終確定した値
  confidence      numeric(4, 3),
  created_at      timestamptz not null default now(),
  constraint ai_reviews_confidence_range check (confidence is null or (confidence >= 0 and confidence <= 1))
);

comment on table public.ai_reviews is
  'AI 抽出結果と人間の最終値の両方を保存する。誤読率を後から測定するため（設計提案書 8-1 リスク 7）。';

create index ai_reviews_target_idx on public.ai_reviews (organization_id, target_type, target_id);

-- -----------------------------------------------------------------------------
-- ステータス遷移の保護
--   精算済みの経費は内容を変更できない。
-- -----------------------------------------------------------------------------

create or replace function app.guard_expense_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'settled' and new.status = 'settled' then
    if new.amount           is distinct from old.amount
    or new.category_id      is distinct from old.category_id
    or new.payment_method   is distinct from old.payment_method
    or new.payer_member_id  is distinct from old.payer_member_id
    or new.used_on          is distinct from old.used_on
    or new.settlement_id    is distinct from old.settlement_id then
      raise exception 'settled expense % cannot be modified', old.id
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 物理削除は権限で禁止しているが、論理削除も精算済みには許さない
  if old.status = 'settled' and new.deleted_at is not null and old.deleted_at is null then
    raise exception 'settled expense % cannot be deleted', old.id
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

create trigger expenses_guard_update
  before update on public.expenses
  for each row execute function app.guard_expense_update();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.expenses   enable row level security;
alter table public.receipts   enable row level security;
alter table public.ai_reviews enable row level security;

alter table public.expenses   force row level security;
alter table public.receipts   force row level security;
alter table public.ai_reviews force row level security;

revoke all on public.expenses, public.receipts, public.ai_reviews from anon, authenticated;

-- 【重要】DELETE は誰にも与えない（要件 3-4 / 11-2）
grant select, insert, update on public.expenses   to authenticated;
grant select, insert         on public.receipts   to authenticated;
grant select                 on public.ai_reviews to authenticated;

-- 閲覧範囲（要件 4-3）
--   viewer / admin / owner : 組織の全件
--   member                 : 自分が立て替えた分と自分が作成した分のみ
create policy expenses_select on public.expenses
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or payer_member_id = (select app.current_member_id(organization_id))
    or created_by = (select auth.uid())
  );

create policy expenses_insert on public.expenses
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'member')));

-- 更新: admin 以上（承認・差戻し）、または本人の draft / returned（修正して再申請）
create policy expenses_update on public.expenses
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or (
      status in ('draft', 'returned')
      and payer_member_id = (select app.current_member_id(organization_id))
    )
  )
  with check ((select app.is_member(organization_id)));

create policy receipts_select on public.receipts
  for select to authenticated using ((select app.is_member(organization_id)));
create policy receipts_insert on public.receipts
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));

create policy ai_reviews_select on public.ai_reviews
  for select to authenticated using ((select app.is_member(organization_id)));

-- ═══════════════════════════════════════════════════════════════════════
-- 007_settlements.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 007_settlements.sql
--   精算（社員単位の一括精算）
--
-- 【絶対要件】
--   精算レコードは更新・削除を禁止する。取消は逆仕訳レコードで表現する（要件 5-5）。
-- =============================================================================

create table public.settlements (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id),
  amount          bigint not null,
  settled_at      timestamptz not null default now(),
  settled_by      uuid not null references public.organization_members (id),
  method          text,                 -- 'bank_transfer' | 'cash' など。会社ごとに運用
  note            text,
  -- 取消時は、元の精算を指す逆仕訳レコードを作る（元レコードは書き換えない）
  reversal_of_settlement_id uuid references public.settlements (id),
  created_at      timestamptz not null default now(),

  constraint settlements_amount_nonzero check (amount <> 0),
  -- 通常の精算は正の金額、逆仕訳は負の金額
  constraint settlements_reversal_sign check (
    (reversal_of_settlement_id is null and amount > 0)
    or
    (reversal_of_settlement_id is not null and amount < 0)
  )
);

comment on table public.settlements is
  '精算の実行記録。追記のみ。取消は reversal_of_settlement_id を持つ負の金額のレコードで表現する。';

-- 1 つの精算を二重に取り消せない
create unique index settlements_single_reversal
  on public.settlements (reversal_of_settlement_id)
  where reversal_of_settlement_id is not null;

create index settlements_member_idx on public.settlements (organization_id, member_id, settled_at desc);

-- -----------------------------------------------------------------------------
-- settlement_items（精算対象の経費）
-- -----------------------------------------------------------------------------

create table public.settlement_items (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  settlement_id   uuid not null references public.settlements (id) on delete restrict,
  expense_id      uuid not null references public.expenses (id) on delete restrict,
  amount          bigint not null,
  created_at      timestamptz not null default now(),
  -- 同じ経費を二重に精算しない
  unique (expense_id)
);

comment on constraint settlement_items_expense_id_key on public.settlement_items is
  '同じ経費を二重に精算できないようにする。';

create index settlement_items_settlement_idx on public.settlement_items (settlement_id);

-- expenses.settlement_id の FK を張る（006 の時点では settlements が未作成のため）
alter table public.expenses
  add constraint expenses_settlement_fk
  foreign key (settlement_id) references public.settlements (id);

-- -----------------------------------------------------------------------------
-- 追記のみを強制する
-- -----------------------------------------------------------------------------

create trigger settlements_append_only
  before update or delete on public.settlements
  for each row execute function app.reject_mutation();

create trigger settlement_items_append_only
  before update or delete on public.settlement_items
  for each row execute function app.reject_mutation();

-- -----------------------------------------------------------------------------
-- 精算対象の条件を DB 側でも保証する
--   精算できるのは「個人立替 かつ 承認済み（返金待ち）」の経費のみ（要件 5-3）。
--   アプリ側のバグで対象外の経費が混ざっても、ここで止まる。
-- -----------------------------------------------------------------------------

create or replace function app.guard_settlement_item()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.expenses%rowtype;
  s public.settlements%rowtype;
begin
  select * into e from public.expenses where id = new.expense_id;
  if not found then
    raise exception 'expense % not found', new.expense_id using errcode = 'foreign_key_violation';
  end if;

  select * into s from public.settlements where id = new.settlement_id;

  if e.organization_id <> new.organization_id or s.organization_id <> new.organization_id then
    raise exception 'settlement_item crosses organizations' using errcode = 'check_violation';
  end if;

  if e.payment_method <> 'personal_advance' then
    raise exception 'expense % is not a personal advance and cannot be settled', e.id
      using errcode = 'check_violation';
  end if;

  if e.status not in ('approved', 'awaiting_settlement') then
    raise exception 'expense % is not approved for settlement (status: %)', e.id, e.status
      using errcode = 'check_violation';
  end if;

  if e.payer_member_id is distinct from s.member_id then
    raise exception 'expense % belongs to a different member than settlement %', e.id, s.id
      using errcode = 'check_violation';
  end if;

  if new.amount <> e.amount then
    raise exception 'settlement_item amount % does not match expense amount %', new.amount, e.amount
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger settlement_items_guard
  before insert on public.settlement_items
  for each row execute function app.guard_settlement_item();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.settlements      enable row level security;
alter table public.settlement_items enable row level security;

alter table public.settlements      force row level security;
alter table public.settlement_items force row level security;

revoke all on public.settlements, public.settlement_items from anon, authenticated;

-- 精算の実行はサーバー側（Server Action）から service_role で行う。
-- 経費のステータス更新と精算レコードの作成を 1 トランザクションにまとめる必要があるため。
grant select on public.settlements      to authenticated;
grant select on public.settlement_items to authenticated;

-- 閲覧: 全件を見られるロール、または自分の精算
create policy settlements_select on public.settlements
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or member_id = (select app.current_member_id(organization_id))
  );

create policy settlement_items_select on public.settlement_items
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or exists (
      select 1 from public.settlements s
       where s.id = settlement_items.settlement_id
         and s.member_id = (select app.current_member_id(settlement_items.organization_id))
    )
  );

-- ═══════════════════════════════════════════════════════════════════════
-- 008_invoices.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 008_invoices.sql
--   請求書（発行）
--
-- 【絶対要件（要件 6-1）】
--   1. 作成＝送信ではない。必ず承認者の目視確認を経由する
--   2. 予約送信も承認を必須とする
--   3. 送信済みの請求書は上書き不可。訂正は新しい番号で再発行する
--   4. 金額は人に入力させない。明細からシステムが計算する
--   5. 二重送信を防止する（排他制御）
-- =============================================================================

-- -----------------------------------------------------------------------------
-- invoice_counters（採番管理）
-- -----------------------------------------------------------------------------

create table public.invoice_counters (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  year            integer not null,
  doc_type        text not null default 'invoice',
  last_number     integer not null default 0,
  updated_at      timestamptz not null default now(),
  primary key (organization_id, year, doc_type),
  constraint invoice_counters_last_number_nonnegative check (last_number >= 0)
);

comment on table public.invoice_counters is
  '請求書番号の採番管理。払い出しは app.next_invoice_sequence() の単一 UPDATE で原子的に行う。';

-- 【排他制御の本体】
--   単一の UPDATE ... RETURNING で行ロックを取得するため、同時実行しても番号は重複しない。
--   「別トランザクションで最大値を読んでから書く」実装は絶対に採用しないこと。
create or replace function app.next_invoice_sequence(
  org uuid,
  target_year integer,
  target_doc_type text default 'invoice'
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_number integer;
begin
  insert into public.invoice_counters (organization_id, year, doc_type, last_number)
  values (org, target_year, target_doc_type, 0)
  on conflict (organization_id, year, doc_type) do nothing;

  update public.invoice_counters
     set last_number = last_number + 1,
         updated_at  = now()
   where organization_id = org
     and year = target_year
     and doc_type = target_doc_type
  returning last_number into next_number;

  return next_number;
end;
$$;

comment on function app.next_invoice_sequence is
  '連番を 1 つ払い出す。破棄しても番号は消費したままにするため、請求書の作成時に呼ぶ（要件 6-3）。';

revoke execute on function app.next_invoice_sequence(uuid, integer, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- invoices
-- -----------------------------------------------------------------------------

create table public.invoices (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  invoice_number  text not null,
  sequence_number integer not null,
  issue_year      integer not null,

  partner_id      uuid not null references public.partners (id),
  -- 送信時点の宛名を凍結して保存する。後で取引先マスタが変わっても請求書は変わらない。
  bill_to_snapshot jsonb not null,

  issue_date      date not null,
  due_date        date not null,
  subject         text not null,

  status          app.invoice_status not null default 'draft',

  -- 金額はすべて明細から計算した結果。人が入力する経路を作らない（要件 6-1 絶対要件 4）。
  subtotal_10     bigint not null default 0,
  tax_10          bigint not null default 0,
  subtotal_8      bigint not null default 0,
  tax_8           bigint not null default 0,
  subtotal_exempt bigint not null default 0,
  total           bigint not null default 0,
  -- 計算に使った端数処理方法を記録する。会社設定を後で変えても過去の請求書は再現できる。
  tax_round       text not null,

  scheduled_at    timestamptz,
  approved_by     uuid references public.organization_members (id),
  approved_at     timestamptz,
  sent_at         timestamptz,
  sent_by         uuid references public.organization_members (id),

  pdf_file_id     uuid references public.files (id),
  -- 訂正再発行の元請求書
  corrects_invoice_id uuid references public.invoices (id),
  discarded_at    timestamptz,
  discard_reason  text,
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 番号は組織内で一意。欠番は作らないが、重複も作らない（要件 6-3）
  unique (organization_id, invoice_number),
  unique (organization_id, issue_year, sequence_number),

  constraint invoices_tax_round_valid check (tax_round in ('ceil', 'floor', 'round')),

  -- 予約送信は承認済みでなければ成立しない（要件 6-1 絶対要件 2）
  constraint invoices_scheduled_requires_approval check (
    status <> 'scheduled' or (approved_at is not null and scheduled_at is not null)
  ),
  -- 送信済みなら送信日時を持つ
  constraint invoices_sent_has_timestamp check (
    status <> 'sent' or sent_at is not null
  ),
  -- 承認済み以降は必ず承認者を持つ
  constraint invoices_approved_has_approver check (
    status not in ('approved', 'scheduled', 'sending', 'sent') or approved_by is not null
  )
);

comment on table public.invoices is
  '発行請求書。作成時に番号を採番し、破棄しても行を残すことで欠番を作らない（要件 6-3）。';

comment on column public.invoices.tax_round is
  '計算時点の端数処理方法。会社設定を変更しても過去の請求書を再現できるようにするため保存する。';

create index invoices_org_status_idx   on public.invoices (organization_id, status);
create index invoices_issue_date_idx   on public.invoices (organization_id, issue_date);
create index invoices_total_idx        on public.invoices (organization_id, total);
create index invoices_partner_idx      on public.invoices (organization_id, partner_id);
create index invoices_scheduled_idx    on public.invoices (scheduled_at)
  where status = 'scheduled';

create trigger invoices_set_updated_at
  before update on public.invoices
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- invoice_items
-- -----------------------------------------------------------------------------

create table public.invoice_items (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null references public.invoices (id) on delete restrict,
  line_no         integer not null,
  name            text not null,
  quantity        numeric(12, 3) not null,
  unit_price      bigint not null,
  -- 10 / 8 / 0（対象外）。「不明」は請求書では認めない。
  tax_rate        smallint not null,
  line_amount     bigint not null,
  created_at      timestamptz not null default now(),
  unique (invoice_id, line_no),
  constraint invoice_items_tax_rate_valid check (tax_rate in (0, 8, 10)),
  constraint invoice_items_quantity_positive check (quantity > 0)
);

create index invoice_items_invoice_idx on public.invoice_items (invoice_id);

-- -----------------------------------------------------------------------------
-- 送信済み請求書の不変性（要件 6-1 絶対要件 3 / 11-2）
-- -----------------------------------------------------------------------------

create or replace function app.guard_invoice_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'sent' then
    if new.invoice_number  is distinct from old.invoice_number
    or new.partner_id      is distinct from old.partner_id
    or new.bill_to_snapshot is distinct from old.bill_to_snapshot
    or new.issue_date      is distinct from old.issue_date
    or new.due_date        is distinct from old.due_date
    or new.subject         is distinct from old.subject
    or new.total           is distinct from old.total
    or new.subtotal_10     is distinct from old.subtotal_10
    or new.tax_10          is distinct from old.tax_10
    or new.subtotal_8      is distinct from old.subtotal_8
    or new.tax_8           is distinct from old.tax_8
    or new.subtotal_exempt is distinct from old.subtotal_exempt
    or new.pdf_file_id     is distinct from old.pdf_file_id
    or new.status          is distinct from old.status then
      raise exception
        'invoice % has been sent and cannot be modified; issue a correction with a new number instead',
        old.invoice_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 破棄済みの請求書は復活させない（番号を再利用させない）
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'invoice % has been discarded and cannot be reactivated', old.invoice_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

create trigger invoices_guard_update
  before update on public.invoices
  for each row execute function app.guard_invoice_update();

-- 送信済み請求書の明細は変更できない
create or replace function app.guard_invoice_item_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  invoice_status app.invoice_status;
  target_invoice uuid;
begin
  target_invoice := coalesce(new.invoice_id, old.invoice_id);
  select status into invoice_status from public.invoices where id = target_invoice;

  if invoice_status in ('sent', 'sending', 'discarded') then
    raise exception 'invoice items cannot be changed once the invoice is % ', invoice_status
      using errcode = 'restrict_violation';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger invoice_items_guard
  before insert or update or delete on public.invoice_items
  for each row execute function app.guard_invoice_item_mutation();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.invoices         enable row level security;
alter table public.invoice_items    enable row level security;
alter table public.invoice_counters enable row level security;

alter table public.invoices         force row level security;
alter table public.invoice_items    force row level security;
alter table public.invoice_counters force row level security;

revoke all on public.invoices, public.invoice_items, public.invoice_counters
  from anon, authenticated;

-- 【重要】DELETE は誰にも与えない
grant select, insert, update on public.invoices      to authenticated;
grant select, insert, update on public.invoice_items to authenticated;
grant select                 on public.invoice_counters to authenticated;

-- 作成は誰でも（member 以上）。閲覧は全メンバー。
create policy invoices_select on public.invoices
  for select to authenticated using ((select app.is_member(organization_id)));

create policy invoices_insert on public.invoices
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));

-- 更新: 送信前は member 以上（作成者による修正）、承認・送信は admin 以上。
-- 「承認・送信」の遷移そのものは Server Action が service_role で行い、
-- ここでは member がステータスを勝手に approved にできないよう制限する。
create policy invoices_update on public.invoices
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or (status in ('draft', 'pending_approval') and (select app.has_role(organization_id, 'member')))
  )
  with check ((select app.is_member(organization_id)));

create policy invoice_items_select on public.invoice_items
  for select to authenticated using ((select app.is_member(organization_id)));
create policy invoice_items_insert on public.invoice_items
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));
create policy invoice_items_update on public.invoice_items
  for update to authenticated
  using ((select app.has_role(organization_id, 'member')))
  with check ((select app.is_member(organization_id)));

create policy invoice_counters_select on public.invoice_counters
  for select to authenticated using ((select app.has_role(organization_id, 'admin')));

-- ═══════════════════════════════════════════════════════════════════════
-- 009_received_invoices_and_mail.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 009_received_invoices_and_mail.sql
--   受領請求書（Resend Inbound 経由）とメール送信記録
-- =============================================================================

-- -----------------------------------------------------------------------------
-- received_invoices
-- -----------------------------------------------------------------------------

create table public.received_invoices (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  partner_id      uuid references public.partners (id),
  -- AI が読み取った生の値。人が確認して partner_id に紐付ける。
  issuer_name_raw text,
  invoice_number_raw text,

  amount          bigint,
  issue_date      date,
  due_date        date,

  file_id         uuid references public.files (id),
  status          app.received_invoice_status not null default 'unconfirmed',
  paid_on         date,
  payment_method  text,

  received_at     timestamptz not null default now(),
  source          text not null default 'inbound_email',
  -- 添付が無い・PDF でないメールも取りこぼさないよう、原メールを保持する
  raw_email       jsonb,
  confirmed_by    uuid references public.organization_members (id),
  confirmed_at    timestamptz,
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.users (id),

  -- AI 抽出の結果を自動で支払済にしない（要件 6-8）
  constraint received_invoices_paid_requires_confirmation check (
    status <> 'paid' or (confirmed_at is not null and paid_on is not null)
  )
);

comment on table public.received_invoices is
  '受領請求書。Resend Inbound で受信し AI が読み取るが、確認は必ず人が行う（要件 6-8）。';

create index received_invoices_status_idx    on public.received_invoices (organization_id, status);
create index received_invoices_due_date_idx  on public.received_invoices (organization_id, due_date)
  where status <> 'paid';
create index received_invoices_issue_date_idx on public.received_invoices (organization_id, issue_date);
create index received_invoices_amount_idx    on public.received_invoices (organization_id, amount);

create trigger received_invoices_set_updated_at
  before update on public.received_invoices
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- email_messages / email_events
-- -----------------------------------------------------------------------------

create table public.email_messages (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  provider        text not null default 'resend',
  provider_message_id text,
  to_addresses    text[] not null,
  cc_addresses    text[] not null default '{}',
  bcc_addresses   text[] not null default '{}',
  subject         text not null,
  body            text,
  -- 'invoice' | 'monthly_report' など
  related_type    text,
  related_id      uuid,
  status          app.email_status not null default 'queued',
  error           text,
  attempt         integer not null default 1,
  sent_at         timestamptz,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.users (id)
);

comment on table public.email_messages is
  '送信記録。成否・日時・宛先・エラーを必ず記録し、失敗時は再送できるようにする（要件 7-4）。';

create index email_messages_related_idx on public.email_messages (organization_id, related_type, related_id);
create index email_messages_status_idx  on public.email_messages (organization_id, status, created_at desc);

create table public.email_events (
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  id               bigint generated always as identity primary key,
  email_message_id uuid not null references public.email_messages (id) on delete restrict,
  -- 'delivered' | 'bounced' | 'complained' | 'opened' など Resend の Webhook イベント
  event            text not null,
  payload          jsonb,
  occurred_at      timestamptz not null default now()
);

comment on table public.email_events is
  'Resend Webhook から受け取る配信イベント。到達性の監視に使う（設計提案書 8-1 リスク 6）。';

create index email_events_message_idx on public.email_events (email_message_id, occurred_at desc);
create index email_events_bounce_idx  on public.email_events (organization_id, occurred_at desc)
  where event in ('bounced', 'complained');

-- 送信記録は書き換えない（誤送信の証跡を残すため）
create trigger email_events_append_only
  before update or delete on public.email_events
  for each row execute function app.reject_mutation();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.received_invoices enable row level security;
alter table public.email_messages    enable row level security;
alter table public.email_events      enable row level security;

alter table public.received_invoices force row level security;
alter table public.email_messages    force row level security;
alter table public.email_events      force row level security;

revoke all on public.received_invoices, public.email_messages, public.email_events
  from anon, authenticated;

-- 受領請求書: 閲覧は全メンバー、確認・支払記録は admin 以上。
-- 登録は Inbound Webhook（service_role）が行うため authenticated には INSERT を与えない。
grant select, update on public.received_invoices to authenticated;

create policy received_invoices_select on public.received_invoices
  for select to authenticated using ((select app.is_member(organization_id)));

create policy received_invoices_update on public.received_invoices
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- メール送信記録: 閲覧は admin 以上。送信そのものは service_role が記録する。
grant select on public.email_messages to authenticated;
grant select on public.email_events   to authenticated;

create policy email_messages_select on public.email_messages
  for select to authenticated using ((select app.has_role(organization_id, 'admin')));

create policy email_events_select on public.email_events
  for select to authenticated using ((select app.has_role(organization_id, 'admin')));

-- ═══════════════════════════════════════════════════════════════════════
-- 010_views.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 010_views.sql
--   集計ビューと電子帳簿保存法の検索ビュー
--
-- 【ビューと RLS】
--   security_invoker = true を指定することで、ビューを参照したユーザーの権限で
--   下位テーブルの RLS が評価される。指定を忘れるとビュー作成者の権限で
--   評価され、組織分離が壊れる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- v_ebook_documents
--   電子帳簿保存法の検索要件（取引年月日・取引金額・取引先）を
--   発行請求書・受領請求書・経費で横断的に満たす（要件 11-1）。
-- -----------------------------------------------------------------------------

create view public.v_ebook_documents
with (security_invoker = true)
as
  select
    'invoice'::text            as doc_type,
    i.id                       as doc_id,
    i.organization_id,
    i.issue_date               as transaction_date,
    i.total                    as amount,
    i.partner_id,
    coalesce(p.name, i.bill_to_snapshot ->> 'companyName') as partner_name,
    i.invoice_number           as document_number,
    i.pdf_file_id              as file_id,
    i.created_at
  from public.invoices i
  left join public.partners p on p.id = i.partner_id
  where i.status = 'sent'

  union all

  select
    'received_invoice'::text,
    r.id,
    r.organization_id,
    r.issue_date,
    r.amount,
    r.partner_id,
    coalesce(p.name, r.issuer_name_raw),
    r.invoice_number_raw,
    r.file_id,
    r.created_at
  from public.received_invoices r
  left join public.partners p on p.id = r.partner_id

  union all

  select
    'expense'::text,
    e.id,
    e.organization_id,
    coalesce(e.used_on, e.submitted_at::date, e.created_at::date),
    e.amount,
    e.partner_id,
    coalesce(p.name, e.partner_name_raw),
    null::text,
    (select rc.file_id from public.receipts rc where rc.expense_id = e.id order by rc.sort_order limit 1),
    e.created_at
  from public.expenses e
  left join public.partners p on p.id = e.partner_id
  where e.deleted_at is null
    and e.status <> 'draft';

comment on view public.v_ebook_documents is
  '電子帳簿保存法の検索要件（取引年月日・取引金額・取引先）を満たす横断ビュー。'
  ' 検索 UI はこのビュー 1 本を参照する。';

grant select on public.v_ebook_documents to authenticated;

-- -----------------------------------------------------------------------------
-- v_expense_settlement_status
--   経費 1 件ごとの精算状況。ダッシュボードの基礎データ。
-- -----------------------------------------------------------------------------

create view public.v_expense_settlement_status
with (security_invoker = true)
as
  select
    e.organization_id,
    e.id                as expense_id,
    e.payer_member_id,
    e.amount,
    e.status,
    e.payment_method,
    e.used_on,
    e.category_id,
    e.settlement_id,
    -- 精算対象かどうか（個人立替のみ）
    (e.payment_method = 'personal_advance')                          as is_settleable,
    -- 承認待ち
    (e.status = 'submitted')                                          as is_awaiting_approval,
    -- 承認済みだが未返金。本モジュールの中心指標（要件 5-1）。
    (e.payment_method = 'personal_advance'
      and e.status in ('approved', 'awaiting_settlement'))            as is_unsettled,
    -- 要確認フラグ（要件 5-7）
    (e.tax_rate_type = 'unknown')                                     as needs_review_tax_rate,
    (not e.has_receipt)                                               as needs_review_receipt,
    ec.is_unknown                                                     as needs_review_category
  from public.expenses e
  join public.expense_categories ec on ec.id = e.category_id
  where e.deleted_at is null;

grant select on public.v_expense_settlement_status to authenticated;

-- -----------------------------------------------------------------------------
-- v_unsettled_by_member
--   社員別の未精算額（要件 5-6）。管理者も本人もここを見る。
-- -----------------------------------------------------------------------------

create view public.v_unsettled_by_member
with (security_invoker = true)
as
  select
    e.organization_id,
    e.payer_member_id                             as member_id,
    count(*)                                      as expense_count,
    sum(e.amount)                                 as unsettled_amount,
    min(e.used_on)                                as oldest_used_on
  from public.expenses e
  where e.deleted_at is null
    and e.payment_method = 'personal_advance'
    and e.status in ('approved', 'awaiting_settlement')
    and e.payer_member_id is not null
  group by e.organization_id, e.payer_member_id;

comment on view public.v_unsettled_by_member is
  '社員別の未精算額。「承認済みだが未返金」の合計（要件 5-6）。';

grant select on public.v_unsettled_by_member to authenticated;

-- -----------------------------------------------------------------------------
-- v_expense_dashboard
--   管理画面の指標（要件 5-6）を 1 行で返す。
-- -----------------------------------------------------------------------------

create view public.v_expense_dashboard
with (security_invoker = true)
as
  select
    e.organization_id,
    sum(e.amount) filter (
      where e.payment_method = 'personal_advance'
        and date_trunc('month', coalesce(e.used_on, e.created_at::date)) = date_trunc('month', current_date)
    )                                                                    as personal_advance_this_month,
    sum(e.amount) filter (
      where e.payment_method = 'personal_advance'
        and e.status in ('submitted', 'approved', 'awaiting_settlement')
    )                                                                    as unsettled_total,
    sum(e.amount) filter (where e.status = 'submitted')                  as awaiting_approval_total,
    sum(e.amount) filter (
      where e.payment_method = 'personal_advance'
        and e.status in ('approved', 'awaiting_settlement')
    )                                                                    as awaiting_payment_total,
    sum(e.amount) filter (where e.status = 'settled')                    as settled_total,
    count(*) filter (where e.tax_rate_type = 'unknown')                  as review_tax_rate_count,
    count(*) filter (where not e.has_receipt)                            as review_no_receipt_count
  from public.expenses e
  where e.deleted_at is null
  group by e.organization_id;

grant select on public.v_expense_dashboard to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 011_storage.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 011_storage.sql
--   領収書・請求書 PDF を保存する非公開バケットと、そのアクセス制御
--
-- 【素の PostgreSQL では何もしない】
--   storage スキーマは Supabase が提供するものなので、
--   ローカル検証用の素の PostgreSQL には存在しない。
--   スキーマが無い場合はスキップし、マイグレーション全体が失敗しないようにする。
--
-- 【権限不足でも全体を止めない】
--   storage.objects は supabase_storage_admin が所有しており、
--   Supabase のプラン・世代によっては SQL から DDL を実行できないことがある。
--   その場合はここで止めずに警告を出し、管理画面から設定してもらう。
--   バケットの設定は後からでも変えられるが、
--   マイグレーション全体が中断すると他のテーブルまで作られないため。
--
-- 【パスの先頭が organization_id である前提】
--   保存パスは organization_id/... の形になっている
--   （src/modules/files/supabase-storage.ts の buildStoragePath）。
--   ポリシーはこの第 1 セグメントを見て組織を判定する。
-- =============================================================================

do $$
declare
  failed text[] := '{}';
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'storage スキーマがないため 011_storage.sql をスキップします（Supabase 以外の環境）';
    return;
  end if;

  -- ── 非公開バケット ────────────────────────────────────────
  --   public = false。閲覧は署名付き URL 経由のみ（要件 10-6）。
  begin
    execute $sql$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values (
        'documents',
        'documents',
        false,
        26214400,  -- 25MB。src/modules/files/inspect.ts の MAX_UPLOAD_BYTES と揃える
        array['image/jpeg', 'image/png', 'image/webp', 'image/tiff', 'application/pdf']
      )
      on conflict (id) do update
        set public = false,
            file_size_limit = excluded.file_size_limit,
            allowed_mime_types = excluded.allowed_mime_types
    $sql$;
    raise notice 'ok  documents バケット（非公開・25MB 上限）';
  exception when others then
    failed := failed || 'バケットの作成'::text;
    raise notice 'NG  バケットの作成に失敗: %', sqlerrm;
  end;

  -- ── 閲覧: 自分の組織のファイルだけ ────────────────────────
  begin
    execute $sql$drop policy if exists documents_select on storage.objects$sql$;
    execute $sql$
      create policy documents_select on storage.objects
        for select to authenticated
        using (
          bucket_id = 'documents'
          and (select app.is_member(((storage.foldername(name))[1])::uuid))
        )
    $sql$;
    raise notice 'ok  閲覧ポリシー（自組織のファイルのみ）';
  exception when others then
    failed := failed || '閲覧ポリシー'::text;
    raise notice 'NG  閲覧ポリシーの作成に失敗: %', sqlerrm;
  end;

  -- ── 追加: 自分の組織にだけ置ける ──────────────────────────
  begin
    execute $sql$drop policy if exists documents_insert on storage.objects$sql$;
    execute $sql$
      create policy documents_insert on storage.objects
        for insert to authenticated
        with check (
          bucket_id = 'documents'
          and (select app.has_role(((storage.foldername(name))[1])::uuid, 'member'))
        )
    $sql$;
    raise notice 'ok  追加ポリシー（自組織のみ）';
  exception when others then
    failed := failed || '追加ポリシー'::text;
    raise notice 'NG  追加ポリシーの作成に失敗: %', sqlerrm;
  end;

  -- ── 差し替えと削除を禁止する ──────────────────────────────
  --   UPDATE / DELETE のポリシーは作らない。そのうえで権限自体を剥奪する。
  --   原本の差し替えと削除を防ぐため（電子帳簿保存法・要件 11-2）。
  begin
    execute $sql$revoke update, delete on storage.objects from authenticated, anon$sql$;
    raise notice 'ok  原本の差し替え・削除を禁止';
  exception when others then
    failed := failed || '差し替え・削除の禁止'::text;
    raise notice 'NG  差し替え・削除の禁止に失敗: %', sqlerrm;
  end;

  if array_length(failed, 1) is null then
    raise notice '=== ストレージの設定が完了しました ===';
  else
    raise warning
      '=== ストレージの設定が一部できませんでした: % ===',
      array_to_string(failed, ' / ');
    raise warning
      '他のテーブルは作られています。上記は管理画面の Storage から設定してください。';
  end if;
end
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 012_expense_approval.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 012_expense_approval.sql
--   経費の承認・差戻し・却下を、原子的に行う関数
--
-- 【なぜアプリ側で 2 回 UPDATE しないのか】
--   承認は「ステータスの更新」と「承認履歴の記録」の 2 つを伴う。
--   アプリ側で順に実行すると、片方だけ成功した状態が起こりうる。
--     ・ステータスだけ変わる → 誰が承認したか分からなくなる（監査不能）
--     ・履歴だけ残る         → 承認していないのに承認記録がある
--
--   1 つの関数にまとめれば、どちらも成功するか、どちらも起きないかになる。
--
-- 【同時実行への対応】
--   2 人の管理者が同時に承認ボタンを押しても、
--   select ... for update で行ロックを取り、後から来たほうは
--   「すでに処理済み」として弾かれる。
--   画面のボタン無効化だけでは不十分（要件 19-2 と同じ考え方）。
-- =============================================================================

create or replace function app.decide_expense(
  target_expense_id uuid,
  decision app.approval_action,
  decision_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e                public.expenses%rowtype;
  approver_id      uuid;
  approver_role    app.member_role;
  allow_self       boolean;
  next_status      app.expense_status;
  updated          integer;
begin
  -- ── 1. 対象を行ロック付きで取得する ──────────────────────
  select * into e
    from public.expenses
   where id = target_expense_id
     and deleted_at is null
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- ── 2. 権限を確認する ────────────────────────────────────
  select m.id, m.role into approver_id, approver_role
    from public.organization_members m
   where m.organization_id = e.organization_id
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;

  if approver_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 承認・差戻し・却下は admin 以上に限定する（要件 4-3）
  if app.role_rank(approver_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 3. 状態を確認する ────────────────────────────────────
  --   承認待ち以外は処理できない。
  --   すでに他の管理者が処理した場合もここで弾かれる。
  if e.status <> 'submitted' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'not_pending',
      'current_status', e.status
    );
  end if;

  -- ── 4. 自己承認を確認する ────────────────────────────────
  --   立替者本人による承認を止める。自分への支払いを自分で承認させないため。
  --
  --   【作成者では判定しない】
  --     経理が社員の代わりに入力して承認する運用は正当なので、
  --     created_by では止めない。止めるのは「自分に返金される経費」だけ。
  select coalesce((value #>> '{}')::boolean, false) into allow_self
    from public.organization_settings
   where organization_id = e.organization_id
     and key = 'allow_self_approval';

  if not coalesce(allow_self, false)
     and e.payer_member_id is not null
     and e.payer_member_id = approver_id then
    return jsonb_build_object('ok', false, 'reason', 'self_approval');
  end if;

  -- ── 5. 差戻しにはコメントを必須にする ────────────────────
  --   何を直せばよいか分からないと、申請者は再申請できない。
  if decision = 'returned'
     and (decision_comment is null or btrim(decision_comment) = '') then
    return jsonb_build_object('ok', false, 'reason', 'comment_required');
  end if;

  -- ── 6. ステータスを遷移させる ────────────────────────────
  next_status := case decision
    when 'approved' then 'approved'::app.expense_status
    when 'returned' then 'returned'::app.expense_status
    when 'rejected' then 'rejected'::app.expense_status
  end;

  update public.expenses
     set status      = next_status,
         approved_by = case when decision = 'approved' then approver_id else null end,
         approved_at = case when decision = 'approved' then now() else null end,
         updated_by  = auth.uid(),
         updated_at  = now()
   where id = target_expense_id
     -- 再確認。ここまでの間に他のトランザクションが変更していないこと。
     and status = 'submitted';

  get diagnostics updated = row_count;

  if updated <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;

  -- ── 7. 承認履歴を残す ────────────────────────────────────
  insert into public.approvals
    (organization_id, target_type, target_id, step_no, approver_id, action, comment)
  values
    (e.organization_id, 'expense', target_expense_id, 1, approver_id, decision,
     nullif(btrim(coalesce(decision_comment, '')), ''));

  return jsonb_build_object(
    'ok', true,
    'expense_id', target_expense_id,
    'status', next_status,
    'approver_id', approver_id,
    'amount', e.amount,
    'payer_member_id', e.payer_member_id
  );
end;
$$;

comment on function app.decide_expense is
  '経費の承認・差戻し・却下。ステータス更新と履歴記録を原子的に行う。'
  ' 権限・自己承認・同時実行をすべてこの中で判定する。';

-- 【authenticated に実行権限を与える理由】
--   この関数は SECURITY DEFINER なので、authenticated が直接持っていない
--   approvals への INSERT 権限を、関数の中でだけ行使できる。
--
--   service_role 経由で呼ぶ案は成立しない。service_role で接続すると
--   auth.uid() が null になり、「誰が承認したか」を関数内で確定できないため。
--   承認者を引数で受け取る形にすると、呼び出し側が他人になりすませてしまう。
--
--   直接呼ばれても安全である。この関数は必ず
--   「権限確認 → 状態確認 → 自己承認確認 → ステータス更新 → 履歴記録」
--   をまとめて行うため、履歴を伴わない承認経路は存在しない。
revoke execute on function app.decide_expense(uuid, app.approval_action, text)
  from public, anon;
grant execute on function app.decide_expense(uuid, app.approval_action, text)
  to authenticated;

-- -----------------------------------------------------------------------------
-- public スキーマの薄いラッパー
--
-- 【なぜ必要か】
--   Supabase の REST/RPC が呼べるのは、API に公開されたスキーマの関数だけ。
--   既定では public のみが公開されている。
--
--   app スキーマを API に公開する案もあるが、それは Supabase 側の設定変更に
--   なるため、「新規顧客の構築手順にコード修正も設定の特殊化も含めない」
--   という方針（要件 15）に反する。
--   ラッパーを 1 つ置くほうが、顧客の環境構築が単純になる。
-- -----------------------------------------------------------------------------

create or replace function public.decide_expense(
  target_expense_id uuid,
  decision app.approval_action,
  decision_comment text default null
)
returns jsonb
language sql
volatile
as $$
  select app.decide_expense(target_expense_id, decision, decision_comment);
$$;

comment on function public.decide_expense is
  'app.decide_expense() の公開ラッパー。Supabase の RPC から呼ぶために存在する。';

revoke execute on function public.decide_expense(uuid, app.approval_action, text)
  from public, anon;
grant execute on function public.decide_expense(uuid, app.approval_action, text)
  to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 013_settlement_execution.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 013_settlement_execution.sql
--   精算の実行と取消を、原子的に行う関数
--
-- 【本モジュールの中心価値】
--   approved（承認済み）を settled（返金済み）に変える処理。
--   「承認済みだが未返金の立替」を把握できることが要件 5-1 の中心なので、
--   この遷移が正確であることが最も重要になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- settlement_items の一意制約を見直す
--
-- 【なぜ外すか】
--   当初 UNIQUE(expense_id) で二重精算を防いでいたが、これでは
--   「誤った振込先で精算 → 取消 → 正しく精算し直す」ができない。
--   取消は逆仕訳で表現するため元の settlement_items は残り続け、
--   同じ経費を二度と精算できなくなる。
--
-- 【代わりに何が守るか】
--   app.guard_settlement_item() トリガが
--   「経費のステータスが approved / awaiting_settlement であること」を検査する。
--   精算済みの経費は status = 'settled' なので、二重精算はここで弾かれる。
--   取消すると status は approved に戻るため、精算し直せる。
-- -----------------------------------------------------------------------------

alter table public.settlement_items drop constraint if exists settlement_items_expense_id_key;

create index if not exists settlement_items_expense_idx on public.settlement_items (expense_id);

-- -----------------------------------------------------------------------------
-- 精算の実行
-- -----------------------------------------------------------------------------

create or replace function app.execute_settlement(
  target_member_id uuid,
  expense_ids uuid[],
  settlement_method text default null,
  settlement_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id       uuid;
  actor_role     app.member_role;
  org_id         uuid;
  total          bigint := 0;
  item_count     integer := 0;
  new_settlement_id uuid;
  e              public.expenses%rowtype;
  expense_id     uuid;
begin
  if expense_ids is null or array_length(expense_ids, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_expenses');
  end if;

  -- ── 1. 対象社員と権限を確認する ──────────────────────────
  select m.organization_id into org_id
    from public.organization_members m
   where m.id = target_member_id;

  if org_id is null then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;

  select m.id, m.role into actor_id, actor_role
    from public.organization_members m
   where m.organization_id = org_id
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;

  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 精算の実行は admin 以上に限定する（要件 4-3）
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 2. 対象の経費を行ロック付きで検査する ────────────────
  foreach expense_id in array expense_ids loop
    select * into e
      from public.expenses
     where id = expense_id
       and deleted_at is null
     for update;

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'expense_not_found', 'expense_id', expense_id);
    end if;

    if e.organization_id <> org_id then
      return jsonb_build_object('ok', false, 'reason', 'cross_organization', 'expense_id', expense_id);
    end if;

    if e.payer_member_id is distinct from target_member_id then
      return jsonb_build_object('ok', false, 'reason', 'different_payer', 'expense_id', expense_id);
    end if;

    -- 精算できるのは個人立替のみ（要件 5-3）
    if e.payment_method <> 'personal_advance' then
      return jsonb_build_object('ok', false, 'reason', 'not_settleable', 'expense_id', expense_id);
    end if;

    -- 承認済みでないものは精算できない。
    -- すでに精算済みの経費もここで弾かれる（二重精算の防止）。
    if e.status not in ('approved', 'awaiting_settlement') then
      return jsonb_build_object(
        'ok', false, 'reason', 'not_approved',
        'expense_id', expense_id, 'current_status', e.status
      );
    end if;

    total := total + e.amount;
    item_count := item_count + 1;
  end loop;

  if total <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'zero_amount');
  end if;

  -- ── 3. 精算レコードを作る ────────────────────────────────
  insert into public.settlements
    (organization_id, member_id, amount, settled_by, method, note)
  values
    (org_id, target_member_id, total, actor_id,
     nullif(btrim(coalesce(settlement_method, '')), ''),
     nullif(btrim(coalesce(settlement_note, '')), ''))
  returning id into new_settlement_id;

  -- ── 4. 対象の経費を紐付ける ──────────────────────────────
  --   guard_settlement_item トリガがここで最終確認する。
  --   ステータス更新より先に行う必要がある（トリガが approved を要求するため）。
  insert into public.settlement_items (organization_id, settlement_id, expense_id, amount)
  select org_id, new_settlement_id, ex.id, ex.amount
    from public.expenses ex
   where ex.id = any(expense_ids);

  -- ── 5. 経費を精算済みにする ──────────────────────────────
  update public.expenses
     set status        = 'settled',
         settlement_id = new_settlement_id,
         updated_by    = auth.uid(),
         updated_at    = now()
   where id = any(expense_ids);

  return jsonb_build_object(
    'ok', true,
    'settlement_id', new_settlement_id,
    'amount', total,
    'expense_count', item_count,
    'member_id', target_member_id
  );
end;
$$;

comment on function app.execute_settlement is
  '承認済みの個人立替を社員単位でまとめて精算する。'
  ' 精算レコード・明細・経費のステータスを原子的に更新する（要件 5-5）。';

-- -----------------------------------------------------------------------------
-- 精算の取消
--
-- 【精算レコードは書き換えない】
--   settlements は追記のみ（トリガで UPDATE / DELETE を拒否）。
--   取消は「元を指す負の金額のレコード」を追加して表現する（要件 5-5）。
--   対象の経費は approved に戻り、正しい内容で精算し直せる。
-- -----------------------------------------------------------------------------

create or replace function app.reverse_settlement(
  target_settlement_id uuid,
  reversal_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s          public.settlements%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  restored   integer;
begin
  select * into s
    from public.settlements
   where id = target_settlement_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 逆仕訳そのものは取り消せない
  if s.reversal_of_settlement_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'is_reversal');
  end if;

  -- 二重取消の防止
  if exists (
    select 1 from public.settlements r where r.reversal_of_settlement_id = target_settlement_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_reversed');
  end if;

  select m.id, m.role into actor_id, actor_role
    from public.organization_members m
   where m.organization_id = s.organization_id
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;

  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 逆仕訳レコード（負の金額）
  insert into public.settlements
    (organization_id, member_id, amount, settled_by, note, reversal_of_settlement_id)
  values
    (s.organization_id, s.member_id, -s.amount, actor_id,
     nullif(btrim(coalesce(reversal_note, '')), ''), target_settlement_id);

  -- 対象の経費を未精算に戻す
  update public.expenses
     set status        = 'approved',
         settlement_id = null,
         updated_by    = auth.uid(),
         updated_at    = now()
   where settlement_id = target_settlement_id;

  get diagnostics restored = row_count;

  return jsonb_build_object(
    'ok', true,
    'settlement_id', target_settlement_id,
    'amount', s.amount,
    'restored_expense_count', restored
  );
end;
$$;

comment on function app.reverse_settlement is
  '精算を取り消す。元レコードは書き換えず、負の金額の逆仕訳を追加する。'
  ' 対象の経費は approved に戻り、精算し直せる。';

-- -----------------------------------------------------------------------------
-- public スキーマの公開ラッパー（Supabase の RPC から呼ぶため）
-- -----------------------------------------------------------------------------

create or replace function public.execute_settlement(
  target_member_id uuid,
  expense_ids uuid[],
  settlement_method text default null,
  settlement_note text default null
)
returns jsonb
language sql
volatile
as $$
  select app.execute_settlement(target_member_id, expense_ids, settlement_method, settlement_note);
$$;

create or replace function public.reverse_settlement(
  target_settlement_id uuid,
  reversal_note text default null
)
returns jsonb
language sql
volatile
as $$
  select app.reverse_settlement(target_settlement_id, reversal_note);
$$;

revoke execute on function app.execute_settlement(uuid, uuid[], text, text) from public, anon;
revoke execute on function app.reverse_settlement(uuid, text) from public, anon;
revoke execute on function public.execute_settlement(uuid, uuid[], text, text) from public, anon;
revoke execute on function public.reverse_settlement(uuid, text) from public, anon;

grant execute on function app.execute_settlement(uuid, uuid[], text, text) to authenticated;
grant execute on function app.reverse_settlement(uuid, text) to authenticated;
grant execute on function public.execute_settlement(uuid, uuid[], text, text) to authenticated;
grant execute on function public.reverse_settlement(uuid, text) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 014_settings_nullable.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 014_settings_nullable.sql
--   organization_settings.value から not null を外す
--
-- 【なぜ必要か】
--   「未設定」を表す方法が無かった。
--
--   登録番号・振込先・送信元メールアドレスなどは、導入直後は空のまま運用が始まる。
--   会社設定の画面で空欄のまま保存すると、その項目は null として送られるが、
--   value 列が not null だったため**保存そのものが失敗していた**。
--
--     null value in column "value" of relation "organization_settings"
--     violates not-null constraint
--
--   1 項目でも空欄があると、その区画の設定が 1 つも保存できない。
--   新しい会社は必ず空欄から始まるため、**全顧客が最初の設定変更でこれに当たる**。
--
-- 【なぜ「行を消す」ではないのか】
--   DELETE はどのテーブルにも許可していない（002_organizations.sql 末尾）。
--   記録を消せないことを土台にしているため、設定だけ例外にはしない。
--   したがって「行はあるが値は null（＝未設定）」を正式に認める。
--
-- 【読み取り側は変更不要】
--   src/modules/organizations/settings.ts は .nullable().default(null) で受ける。
--   012_expense_approval.sql は coalesce((value #>> '{}')::boolean, false) で受ける。
--   どちらも null をそのまま「未設定」として扱う。
--
-- 【この誤りが自動検査をすり抜けた理由】
--   単体テストは Supabase クライアントを差し替えて動かしており、
--   DB の制約までは通らない。
--   DB 検証（test-harness）は SQL から直接 insert しており、
--   画面 → PostgREST → DB という実際の経路を通っていなかった。
--   再発防止として 040_assert_acceptance.sql に検査を追加した。
-- =============================================================================

alter table public.organization_settings
  alter column value drop not null;

comment on column public.organization_settings.value is
  '設定値（JSON）。null は「未設定」を意味する。key の一覧と型は '
  'src/modules/organizations/settings.ts が正本。';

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

-- ═══════════════════════════════════════════════════════════════════════
-- 確認（下の Results に表が出ます。判定がすべて OK なら成功です）
-- ═══════════════════════════════════════════════════════════════════════

select
  row_number() over (order by sort) as "#",
  item   as "確認する項目",
  result as "結果",
  verdict as "判定"
from (
  -- 業務テーブルが揃っているか
  select 1 as sort,
    'テーブル' as item,
    count(*)::text || ' 個' as result,
    case when count(*) >= 25 then 'OK' else '不足' end as verdict
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
  union all
  -- 組織ごとのデータ分離（RLS）
  select 2,
    'RLS ポリシー',
    count(*)::text || ' 個',
    case when count(*) >= 50 then 'OK' else '不足' end
  from pg_policies where schemaname = 'public'
  union all
  -- ここが 0 でないと他社のデータが見える
  select 3,
    'RLS が無いテーブル',
    coalesce(string_agg(c.relname, ', ' order by c.relname), 'なし'),
    case when count(*) = 0 then 'OK' else '危険' end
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
    )
  union all
  -- 承認・精算などの処理本体
  select 4,
    '処理の関数（app）',
    count(*)::text || ' 個',
    case when count(*) >= 10 then 'OK' else '不足' end
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'app'
  union all
  -- 領収書の保存先。非公開であること。
  select 5,
    '領収書の保管場所',
    coalesce(
      (select case when public then '公開されている' else '非公開' end
         from storage.buckets where id = 'documents'),
      '未作成'),
    coalesce(
      (select case when public then '危険' else 'OK' end
         from storage.buckets where id = 'documents'),
      '要設定')
  union all
  -- 保管場所のアクセス制御（自組織のファイルだけ見える）
  select 6,
    '保管場所のアクセス制御',
    (select count(*)::text || ' 個'
       from pg_policies
      where schemaname = 'storage' and policyname like 'documents\_%'),
    case
      when (select count(*) from pg_policies
             where schemaname = 'storage' and policyname like 'documents\_%') = 2
      then 'OK' else '要設定'
    end
  union all
  -- 会社が登録されているか（この時点では 0 が正しい）
  select 7,
    '登録済みの会社',
    (select count(*)::text || ' 社' from public.organizations),
    'この時点では 0 社が正しい'
) as checks
order by sort;
