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

-- ═══════════════════════════════════════════════════════════════════════
-- 015_invoice_issuance.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 015_invoice_issuance.sql
--   請求書の作成・承認・送信・破棄と、受領請求書の手動登録
--
-- 【設計の記録】 docs/decisions/0007-invoice-issuance-and-receiving.md
--
-- 【金額は DB が計算する（要件 6-1 絶対要件 4）】
--   app.save_invoice() は明細（品目・数量・単価・税率）だけを受け取り、
--   行金額・税率ごとの税抜合計・税額・総額をここで計算して保存する。
--   RPC は authenticated に公開されるため、画面側で計算した金額を受け取ると
--   API を直接叩いて金額を偽れてしまう。
--
--   計算規則は modules/invoices/domain/tax.ts と同じ:
--     行金額   = floor(数量 × 単価)
--     税額     = 税率ごとの税抜合計 × 税率 を、税率ごとに 1 回だけ端数処理
--     端数処理 = 会社設定 tax_round（ceil / floor / round = 四捨五入）
--   両者の一致は supabase/test-harness/040_assert_acceptance.sql で確認する。
--
-- 【二重送信の防止（要件 6-1 絶対要件 5）】
--   送信の開始は「状態が送信待ちのときだけ sending にする」条件付き更新で行う。
--   同時に 2 回押されても、sending を取れるのは 1 回だけ。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 列の追加
-- -----------------------------------------------------------------------------

alter table public.invoices
  add column if not exists recipients text[] not null default '{}',
  add column if not exists cc text[] not null default '{}',
  -- 作成者が希望した送信タイミング（GAS 版フォームの「送信タイミング」「予約日時」）。
  -- 希望にすぎない。実際に送る・予約するのは承認者が承認したときだけ（要件 6-1 絶対要件 2）。
  add column if not exists requested_send_mode text not null default 'now',
  add column if not exists requested_send_at timestamptz,
  add column if not exists send_error text,
  add column if not exists send_attempts integer not null default 0,
  add column if not exists last_send_attempt_at timestamptz;

comment on column public.invoices.recipients is
  '送信先メールアドレス。取引先マスタから初期値を取り、承認時に画面で修正できる（要件 6-1）。';
do $$
begin
  alter table public.invoices add constraint invoices_requested_send_mode_check
    check (requested_send_mode in ('now', 'schedule'));
exception when duplicate_object then null;
end $$;

comment on column public.invoices.cc is
  'CC の送信先。取引先マスタの CC を初期値にし、承認時に画面で修正できる（GAS 版の CC 列を継承）。';

-- 取引先: 敬称・CC・最終利用日（GAS 版の customers シートの列を継承）
alter table public.partners
  add column if not exists honorific text,
  add column if not exists cc_emails text[] not null default '{}',
  add column if not exists last_used_at timestamptz;

do $$
begin
  alter table public.partners add constraint partners_honorific_check
    check (honorific is null or honorific in ('御中', '様'));
exception when duplicate_object then null;
end $$;

comment on column public.partners.honorific is
  '宛名の一番下の行に付ける敬称（御中／様）。未設定なら担当者名には様、会社・部署には御中を付ける。';
comment on column public.partners.last_used_at is
  '最後に請求書を作った日時。請求書フォームの取引先一覧を、最近使った順に並べるために使う。';

comment on column public.invoices.send_error is
  '直近の送信失敗の内容。再送に成功すると消える。';

alter table public.received_invoices
  add column if not exists sender_email text,
  add column if not exists subject text,
  add column if not exists ai_confidence numeric(4, 3);

comment on column public.received_invoices.ai_confidence is
  'AI 読み取りの確信度（0〜1）。低いものは画面で要確認として示す。値は確定値ではない。';

-- -----------------------------------------------------------------------------
-- 2. 送信済みの不変性に宛先を加える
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
    or new.recipients      is distinct from old.recipients
    or new.cc              is distinct from old.cc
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

-- -----------------------------------------------------------------------------
-- 3. 端数処理（modules/shared/domain/integer-math.ts の divideAndRound と同じ規則）
-- -----------------------------------------------------------------------------

create or replace function app.round_div(n numeric, d integer, mode text)
returns bigint
language sql
immutable
as $$
  select case mode
    when 'floor' then floor(n / d)
    when 'ceil'  then ceil(n / d)
    -- round-half-up: 0.5 は常に大きい方へ（-0.5 → 0）
    else floor(n / d + 0.5)
  end::bigint;
$$;

comment on function app.round_div is
  'n / d を ceil / floor / round(half-up) で丸める。TypeScript の divideAndRound と一致させること。';

-- -----------------------------------------------------------------------------
-- 4. 呼び出し元の確認（共通）
-- -----------------------------------------------------------------------------

create or replace function app.current_member(org uuid)
returns table (member_id uuid, member_role app.member_role)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id, m.role
    from public.organization_members m
   where m.organization_id = org
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;
$$;

revoke execute on function app.current_member(uuid) from public, anon;

-- -----------------------------------------------------------------------------
-- 5. 作成・修正
-- -----------------------------------------------------------------------------

-- 引数を増やす前の版が残っていると、同名の関数が 2 つになり呼び出しが曖昧になる。先に消す。
drop function if exists public.save_invoice(uuid, uuid, date, date, text, text, jsonb);
drop function if exists app.save_invoice(uuid, uuid, date, date, text, text, jsonb);
drop function if exists public.begin_invoice_send(uuid, text, timestamptz, text[], uuid);
drop function if exists app.begin_invoice_send(uuid, text, timestamptz, text[], uuid);

create or replace function app.save_invoice(
  target_invoice_id uuid,
  target_partner_id uuid,
  target_issue_date date,
  target_due_date   date,
  target_subject    text,
  target_note       text,
  target_items      jsonb,
  target_send_mode  text        default 'now',
  target_send_at    timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p            public.partners%rowtype;
  inv          public.invoices%rowtype;
  actor_id     uuid;
  actor_role   app.member_role;
  item         jsonb;
  line_no      integer := 0;
  q            numeric;
  price        bigint;
  rate         integer;
  item_name    text;
  prefix       text;
  rounding     text;
  seq          integer;
  number_text  text;
  snapshot     jsonb;
  default_to   text[];
  default_cc   text[];
  send_mode    text := coalesce(nullif(btrim(coalesce(target_send_mode, '')), ''), 'now');
  send_at      timestamptz;
  b10 bigint; b8 bigint; b0 bigint; t10 bigint; t8 bigint;
begin
  -- ── 取引先と呼び出し元 ────────────────────────────────────
  select * into p from public.partners where id = target_partner_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'partner_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(p.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 入力の検査 ──────────────────────────────────────────
  if target_subject is null or btrim(target_subject) = '' then
    return jsonb_build_object('ok', false, 'reason', 'subject_required');
  end if;
  if target_issue_date is null or target_due_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_items is null or jsonb_typeof(target_items) <> 'array'
     or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if send_mode not in ('now', 'schedule') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_mode');
  end if;
  -- 「日時を指定して予約」なのに日時が無ければ受け付けない（GAS 版は黙って今すぐ扱いにしていた）
  if send_mode = 'schedule' and target_send_at is null then
    return jsonb_build_object('ok', false, 'reason', 'send_at_required');
  end if;
  send_at := case when send_mode = 'schedule' then target_send_at else null end;

  if jsonb_array_length(target_items) > 200 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  for item in select * from jsonb_array_elements(target_items) loop
    line_no := line_no + 1;
    begin
      item_name := btrim(item ->> 'name');
      q     := (item ->> 'quantity')::numeric;
      price := (item ->> 'unit_price')::bigint;
      rate  := coalesce((item ->> 'tax_rate')::integer, 10);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', line_no);
    end;

    if item_name is null or item_name = '' or q is null or price is null
       or q <= 0 or q <> round(q, 3) or rate not in (0, 8, 10) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', line_no);
    end if;
  end loop;

  -- ── 会社設定 ────────────────────────────────────────────
  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = p.organization_id and key = 'invoice_number_prefix'), 'INV')
    into prefix;
  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = p.organization_id and key = 'tax_round'), 'round')
    into rounding;

  if prefix !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_prefix');
  end if;
  if rounding not in ('ceil', 'floor', 'round') then
    rounding := 'round';
  end if;

  -- 宛名は保存時点で凍結する。後で取引先マスタが変わっても請求書は変わらない。
  snapshot := jsonb_build_object(
    'name', p.name,
    'department', p.department,
    'contact_name', p.contact_name,
    'honorific', p.honorific,
    'email', p.email,
    'postal_code', p.postal_code,
    'address', p.address
  );
  default_to := case when p.email is null or btrim(p.email) = '' then '{}'::text[]
                     else array[btrim(p.email)] end;
  default_cc := coalesce(p.cc_emails, '{}'::text[]);

  -- ── 新規：採番して作る ────────────────────────────────────
  if target_invoice_id is null then
    seq := app.next_invoice_sequence(p.organization_id, extract(year from target_issue_date)::integer);
    number_text := prefix || '-' || extract(year from target_issue_date)::integer || '-' || lpad(seq::text, 4, '0');

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, number_text, seq, extract(year from target_issue_date)::integer,
      p.id, snapshot, default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号は据え置き、承認・予約・PDF は取り消す ─────────
  else
    select * into inv from public.invoices where id = target_invoice_id for update;
    if not found or inv.organization_id <> p.organization_id then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    if inv.status not in ('pending_approval', 'approved', 'scheduled') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'current_status', inv.status);
    end if;
    -- 承認後の修正は承認者だけが行える（承認を取り消すことになるため）
    if inv.status <> 'pending_approval' and app.role_rank(actor_role) < app.role_rank('admin') then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
    end if;

    update public.invoices
       set partner_id       = p.id,
           bill_to_snapshot = snapshot,
           recipients       = case when inv.partner_id = p.id then inv.recipients else default_to end,
           cc               = case when inv.partner_id = p.id then inv.cc else default_cc end,
           requested_send_mode = send_mode,
           requested_send_at   = send_at,
           issue_date       = target_issue_date,
           due_date         = target_due_date,
           subject          = btrim(target_subject),
           note             = nullif(btrim(coalesce(target_note, '')), ''),
           status           = 'pending_approval',
           approved_by      = null,
           approved_at      = null,
           scheduled_at     = null,
           pdf_file_id      = null,
           send_error       = null,
           tax_round        = rounding,
           updated_by       = auth.uid()
     where id = inv.id
    returning * into inv;

    delete from public.invoice_items where invoice_id = inv.id;
  end if;

  -- 取引先一覧を「最近使った順」に並べるため（GAS 版の 最終利用日）
  update public.partners set last_used_at = now() where id = p.id;

  -- ── 明細を入れて、金額を計算する ─────────────────────────
  line_no := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    line_no := line_no + 1;
    q     := (item ->> 'quantity')::numeric;
    price := (item ->> 'unit_price')::bigint;
    rate  := coalesce((item ->> 'tax_rate')::integer, 10);

    insert into public.invoice_items
      (organization_id, invoice_id, line_no, name, quantity, unit_price, tax_rate, line_amount)
    values
      (inv.organization_id, inv.id, line_no, btrim(item ->> 'name'), q, price, rate,
       floor(q * price)::bigint);
  end loop;

  select coalesce(sum(line_amount) filter (where tax_rate = 10), 0),
         coalesce(sum(line_amount) filter (where tax_rate = 8), 0),
         coalesce(sum(line_amount) filter (where tax_rate = 0), 0)
    into b10, b8, b0
    from public.invoice_items
   where invoice_id = inv.id;

  -- 税率ごとに 1 回だけ端数処理する（行ごとに計算して合算しない）
  t10 := app.round_div(b10 * 10, 100, rounding);
  t8  := app.round_div(b8 * 8, 100, rounding);

  update public.invoices
     set subtotal_10 = b10, tax_10 = t10,
         subtotal_8 = b8, tax_8 = t8,
         subtotal_exempt = b0,
         total = b10 + b8 + b0 + t10 + t8
   where id = inv.id;

  return jsonb_build_object(
    'ok', true,
    'invoice_id', inv.id,
    'invoice_number', inv.invoice_number,
    'total', b10 + b8 + b0 + t10 + t8,
    'created', target_invoice_id is null
  );
end;
$$;

comment on function app.save_invoice is
  '請求書を作成・修正する。金額は明細から DB が計算する。新規作成時に採番し、修正しても番号は変えない。';

-- -----------------------------------------------------------------------------
-- 6. 送信の開始（即時送信・予約承認）
-- -----------------------------------------------------------------------------

create or replace function app.begin_invoice_send(
  target_invoice_id   uuid,
  send_mode           text,
  target_scheduled_at timestamptz,
  target_recipients   text[],
  target_pdf_file_id  uuid,
  target_cc           text[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  addr       text;
  cleaned    text[] := '{}';
  cleaned_cc text[] := '{}';
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  -- 送信・予約承認は admin 以上（要件 4-3）
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 送信待ち（承認前）か、送信に失敗して再送を待っているものだけ
  if inv.status not in ('pending_approval', 'approved') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', inv.status);
  end if;

  foreach addr in array coalesce(target_recipients, '{}') loop
    addr := btrim(addr);
    if addr = '' then continue; end if;
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', addr);
    end if;
    cleaned := cleaned || lower(addr);
  end loop;

  if array_length(cleaned, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'recipient_required');
  end if;
  if array_length(cleaned, 1) > 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  foreach addr in array coalesce(target_cc, '{}') loop
    addr := btrim(addr);
    if addr = '' then continue; end if;
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', addr);
    end if;
    if not (lower(addr) = any(cleaned)) and not (lower(addr) = any(cleaned_cc)) then
      cleaned_cc := cleaned_cc || lower(addr);
    end if;
  end loop;
  if coalesce(array_length(cleaned_cc, 1), 0) > 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  -- 送る PDF は承認者が見たもの。同じ組織のファイルでなければならない。
  if target_pdf_file_id is null or not exists (
    select 1 from public.files f
     where f.id = target_pdf_file_id and f.organization_id = inv.organization_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'pdf_required');
  end if;

  if send_mode = 'now' then
    update public.invoices
       set status               = 'sending',
           recipients           = cleaned,
           cc                   = cleaned_cc,
           pdf_file_id          = target_pdf_file_id,
           approved_by          = coalesce(approved_by, actor_id),
           approved_at          = coalesce(approved_at, now()),
           scheduled_at         = null,
           send_attempts        = send_attempts + 1,
           last_send_attempt_at = now(),
           updated_by           = auth.uid()
     where id = inv.id;

  elsif send_mode = 'schedule' then
    if target_scheduled_at is null or target_scheduled_at <= now() + interval '1 minute' then
      return jsonb_build_object('ok', false, 'reason', 'schedule_in_past');
    end if;

    update public.invoices
       set status       = 'scheduled',
           recipients   = cleaned,
           cc           = cleaned_cc,
           pdf_file_id  = target_pdf_file_id,
           approved_by  = actor_id,
           approved_at  = now(),
           scheduled_at = target_scheduled_at,
           updated_by   = auth.uid()
     where id = inv.id;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_mode');
  end if;

  return jsonb_build_object(
    'ok', true,
    'invoice_id', inv.id,
    'invoice_number', inv.invoice_number,
    'organization_id', inv.organization_id,
    'mode', send_mode,
    'recipients', to_jsonb(cleaned),
    'cc', to_jsonb(cleaned_cc),
    'actor_member_id', actor_id
  );
end;
$$;

comment on function app.begin_invoice_send is
  '送信を開始する（即時: sending / 予約: scheduled）。条件付き更新なので二重に開始されない。';

-- -----------------------------------------------------------------------------
-- 7. 送信の結果を記録する
--   利用者の操作（即時送信）からは authenticated で、
--   予約送信の Cron からは service_role で呼ばれる。
-- -----------------------------------------------------------------------------

create or replace function app.finish_invoice_send(
  target_invoice_id uuid,
  succeeded         boolean,
  failure_message   text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  -- auth.uid() が無いのは service_role（Cron）だけ。利用者なら admin 以上を要求する。
  if auth.uid() is not null then
    select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
    if actor_id is null or app.role_rank(actor_role) < app.role_rank('admin') then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
    end if;
  end if;

  if inv.status <> 'sending' then
    return jsonb_build_object('ok', false, 'reason', 'not_sending', 'current_status', inv.status);
  end if;

  if succeeded then
    update public.invoices
       set status     = 'sent',
           sent_at    = now(),
           sent_by    = coalesce(actor_id, inv.approved_by),
           send_error = null
     where id = inv.id;
  else
    -- 失敗したら「承認済み・未送信」に戻し、画面から再送できるようにする（要件 7-4）
    update public.invoices
       set status     = 'approved',
           send_error = left(coalesce(failure_message, '送信に失敗しました'), 1000)
     where id = inv.id;
  end if;

  return jsonb_build_object('ok', true, 'status', case when succeeded then 'sent' else 'approved' end);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. 予約送信の対象を取る（Cron / service_role 専用）
-- -----------------------------------------------------------------------------

create or replace function app.claim_due_invoices(max_count integer default 20)
returns table (invoice_id uuid, organization_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  update public.invoices i
     set status               = 'sending',
         send_attempts        = i.send_attempts + 1,
         last_send_attempt_at = now()
   where i.id in (
     select c.id
       from public.invoices c
      where c.status = 'scheduled'
        -- 予約は承認済みでなければ成立しない（制約でも保証しているが、ここでも確認する）
        and c.approved_at is not null
        and c.scheduled_at <= now()
      order by c.scheduled_at
      limit max_count
      for update skip locked
   )
  returning i.id, i.organization_id;
end;
$$;

comment on function app.claim_due_invoices is
  '予約時刻を過ぎた請求書を sending にして返す。複数の Cron が重なっても同じ請求書を二度取らない。';

-- -----------------------------------------------------------------------------
-- 9. 破棄
-- -----------------------------------------------------------------------------

create or replace function app.discard_invoice(target_invoice_id uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  if inv.status in ('sent', 'sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable', 'current_status', inv.status);
  end if;

  -- admin 以上、または承認前の請求書を作った本人
  if app.role_rank(actor_role) < app.role_rank('admin')
     and not (inv.status = 'pending_approval' and inv.created_by = auth.uid()) then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  update public.invoices
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         scheduled_at   = null,
         updated_by     = auth.uid()
   where id = inv.id;

  return jsonb_build_object('ok', true, 'invoice_number', inv.invoice_number);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. 権限と公開用の入口
--   PostgREST は public スキーマの関数だけを RPC として公開する。
-- -----------------------------------------------------------------------------

revoke execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) from public, anon;
revoke execute on function app.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) from public, anon;
revoke execute on function app.finish_invoice_send(uuid, boolean, text) from public, anon;
revoke execute on function app.discard_invoice(uuid, text) from public, anon;
revoke execute on function app.claim_due_invoices(integer) from public, anon, authenticated;

grant execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) to authenticated;
grant execute on function app.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) to authenticated;
grant execute on function app.finish_invoice_send(uuid, boolean, text) to authenticated;
grant execute on function app.discard_invoice(uuid, text) to authenticated;
grant execute on function app.current_member(uuid) to authenticated;

create or replace function public.save_invoice(
  target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date,
  target_subject text, target_note text, target_items jsonb,
  target_send_mode text default 'now', target_send_at timestamptz default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_invoice(target_invoice_id, target_partner_id, target_issue_date, target_due_date,
                          target_subject, target_note, target_items, target_send_mode, target_send_at);
$$;

create or replace function public.begin_invoice_send(
  target_invoice_id uuid, send_mode text, target_scheduled_at timestamptz,
  target_recipients text[], target_pdf_file_id uuid, target_cc text[] default '{}'
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.begin_invoice_send(target_invoice_id, send_mode, target_scheduled_at,
                                target_recipients, target_pdf_file_id, target_cc);
$$;

create or replace function public.finish_invoice_send(
  target_invoice_id uuid, succeeded boolean, failure_message text
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.finish_invoice_send(target_invoice_id, succeeded, failure_message);
$$;

create or replace function public.discard_invoice(target_invoice_id uuid, reason text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.discard_invoice(target_invoice_id, reason);
$$;

create or replace function public.claim_due_invoices(max_count integer default 20)
returns table (invoice_id uuid, organization_id uuid)
language sql security invoker set search_path = public, pg_temp as $$
  select * from app.claim_due_invoices(max_count);
$$;

revoke execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) from public, anon;
revoke execute on function public.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) from public, anon;
revoke execute on function public.finish_invoice_send(uuid, boolean, text) from public, anon;
revoke execute on function public.discard_invoice(uuid, text) from public, anon;
revoke execute on function public.claim_due_invoices(integer) from public, anon, authenticated;

grant execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) to authenticated;
grant execute on function public.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) to authenticated;
grant execute on function public.finish_invoice_send(uuid, boolean, text) to authenticated;
grant execute on function public.discard_invoice(uuid, text) to authenticated;

-- 予約送信の対象取得は Cron（service_role）だけが行う。
-- ローカルの検証環境には service_role が無いため、存在するときだけ付与する。
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function app.claim_due_invoices(integer) to service_role';
    execute 'grant execute on function public.claim_due_invoices(integer) to service_role';
    execute 'grant execute on function app.finish_invoice_send(uuid, boolean, text) to service_role';
    execute 'grant execute on function public.finish_invoice_send(uuid, boolean, text) to service_role';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 11. 請求書への直接の書き込みを閉じる
--
--   008 では送信前の請求書を member が直接 UPDATE できた。
--   そのままでは PostgREST から total を書き換えられ、
--   「金額は明細からシステムが計算する」（絶対要件 4）が守れない。
--   書き込みはすべて上の関数（security definer）を経由させる。
--   閲覧（SELECT）は従来どおり RLS で組織内に限って許可する。
-- -----------------------------------------------------------------------------

revoke insert, update on public.invoices      from authenticated;
revoke insert, update on public.invoice_items from authenticated;

-- -----------------------------------------------------------------------------
-- 12. 受領請求書を画面から登録できるようにする
--   メール転送（Webhook）は service_role で登録する。
--   郵送・手渡しの請求書は、メンバーが画面から PDF・画像をアップロードして登録する。
-- -----------------------------------------------------------------------------

grant insert on public.received_invoices to authenticated;

drop policy if exists received_invoices_insert on public.received_invoices;
create policy received_invoices_insert on public.received_invoices
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'member'))
    and status = 'unconfirmed'
    and source = 'upload'
  );

-- -----------------------------------------------------------------------------
-- 13. 「送信中」のまま止まった請求書を戻す
--
--   メールを送ってから結果を書き込むまでの間にサーバーが止まると、
--   請求書は「送信中」のまま残る。送れたかどうかは送信記録（email_messages）で判断する。
--     - この送信の開始後に「送信成功」の記録がある → 送信済みにする
--     - 記録がない → 承認済み・未送信に戻し、画面から再送できるようにする
--   送信中の請求書を誤って戻さないよう、開始から 10 分経ったものだけを対象にする。
-- -----------------------------------------------------------------------------

create or replace function app.recover_stuck_invoice(target_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  delivered  boolean;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null or app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sending' then
    return jsonb_build_object('ok', false, 'reason', 'not_sending', 'current_status', inv.status);
  end if;

  if inv.last_send_attempt_at is not null and inv.last_send_attempt_at > now() - interval '10 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'still_sending');
  end if;

  select exists (
    select 1 from public.email_messages e
     where e.organization_id = inv.organization_id
       and e.related_type = 'invoice'
       and e.related_id = inv.id
       and e.status = 'sent'
       and e.created_at >= coalesce(inv.last_send_attempt_at, inv.approved_at, inv.created_at)
  ) into delivered;

  if delivered then
    update public.invoices
       set status = 'sent', sent_at = now(), sent_by = actor_id, send_error = null
     where id = inv.id;
  else
    update public.invoices
       set status = 'approved',
           send_error = '送信の途中で処理が止まりました。送信記録に成功の記録がないため、未送信として戻しました。'
     where id = inv.id;
  end if;

  return jsonb_build_object('ok', true, 'status', case when delivered then 'sent' else 'approved' end);
end;
$$;

revoke execute on function app.recover_stuck_invoice(uuid) from public, anon;
grant execute on function app.recover_stuck_invoice(uuid) to authenticated;

create or replace function public.recover_stuck_invoice(target_invoice_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.recover_stuck_invoice(target_invoice_id);
$$;

revoke execute on function public.recover_stuck_invoice(uuid) from public, anon;
grant execute on function public.recover_stuck_invoice(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 14. 受領請求書の状態遷移を守る（要件 6-8）
--
--   未確認 → 確認済 → 支払済 の順にしか進めない。
--     - 確認した人と日時は DB が記録する（画面から偽れない）
--     - 確認済を未確認に戻すことはできる（確認の取り消し）。支払済は戻せない
--     - 確認済・支払済の金額や取引先は変えられない。直すときは未確認に戻す
--     - 受信経路・原本ファイル・原メールはいつでも変えられない（電子帳簿保存法）
-- -----------------------------------------------------------------------------

create or replace function app.guard_received_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
begin
  if new.organization_id is distinct from old.organization_id
     or new.source      is distinct from old.source
     or new.file_id     is distinct from old.file_id
     or new.raw_email   is distinct from old.raw_email
     or new.received_at is distinct from old.received_at
     or new.sender_email is distinct from old.sender_email
     or new.inbound_email_id is distinct from old.inbound_email_id
     or new.inbound_attachment_key is distinct from old.inbound_attachment_key then
    raise exception '受領請求書の受信記録と原本は変更できません';
  end if;

  if old.status = 'paid' then
    if new.status <> 'paid'
       or (to_jsonb(new) - array['note', 'updated_at', 'updated_by'])
          is distinct from (to_jsonb(old) - array['note', 'updated_at', 'updated_by']) then
      raise exception '支払済の受領請求書は変更できません（備考のみ変更できます）';
    end if;
    new.updated_by := auth.uid();
    return new;
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'unconfirmed' and new.status = 'confirmed') or
      (old.status = 'confirmed'   and new.status = 'paid') or
      (old.status = 'confirmed'   and new.status = 'unconfirmed')
    ) then
      raise exception '受領請求書の状態を % から % には変更できません', old.status, new.status;
    end if;
  end if;

  -- 確認済のまま内容を変えることはできない（確認した内容と記録が食い違う）
  if old.status = 'confirmed' and new.status in ('confirmed', 'paid')
     and (new.partner_id         is distinct from old.partner_id
       or new.amount             is distinct from old.amount
       or new.issue_date         is distinct from old.issue_date
       or new.due_date           is distinct from old.due_date
       or new.invoice_number_raw is distinct from old.invoice_number_raw
       or new.issuer_name_raw    is distinct from old.issuer_name_raw) then
    raise exception '確認済の内容は変更できません。「確認を取り消す」で未確認に戻してから修正してください';
  end if;

  if new.status = 'confirmed' and old.status = 'unconfirmed' then
    if new.amount is null or new.amount <= 0 or new.due_date is null then
      raise exception '金額と支払期日を入力してから確認済にしてください';
    end if;
    select member_id into actor_id from app.current_member(new.organization_id);
    new.confirmed_by := actor_id;
    new.confirmed_at := now();
  elsif new.status = 'unconfirmed' then
    new.confirmed_by := null;
    new.confirmed_at := null;
  elsif new.status = 'confirmed' then
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  elsif new.status = 'paid' then
    if new.paid_on is null then
      raise exception '支払日を入力してください';
    end if;
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  end if;

  if new.status <> 'paid' then
    new.paid_on := null;
    new.payment_method := null;
  end if;

  new.updated_by := auth.uid();
  return new;
end;
$$;

drop trigger if exists received_invoices_guard on public.received_invoices;
create trigger received_invoices_guard
  before update on public.received_invoices
  for each row execute function app.guard_received_invoice();

-- 画面からの登録でも、確認者・支払日を先に埋めさせない
create or replace function app.guard_received_invoice_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    new.confirmed_by := null;
    new.confirmed_at := null;
    new.paid_on := null;
    new.payment_method := null;
    new.raw_email := null;
    new.inbound_email_id := null;
    new.inbound_attachment_key := null;
    new.received_at := now();
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists received_invoices_guard_insert on public.received_invoices;
create trigger received_invoices_guard_insert
  before insert on public.received_invoices
  for each row execute function app.guard_received_invoice_insert();

-- -----------------------------------------------------------------------------
-- 15. 受信したメールの重複取り込みを防ぐ
--   Resend は Webhook を再送することがある。同じメールの同じ添付は 1 回だけ登録する。
-- -----------------------------------------------------------------------------

alter table public.received_invoices
  add column if not exists inbound_email_id text,
  add column if not exists inbound_attachment_key text;

comment on column public.received_invoices.inbound_email_id is
  'Resend の受信メール ID。Webhook の再送で二重登録しないために使う。';

create unique index if not exists received_invoices_inbound_unique
  on public.received_invoices (organization_id, inbound_email_id, inbound_attachment_key)
  where inbound_email_id is not null;

-- -----------------------------------------------------------------------------
-- 16. 請求書の作成画面から新しい取引先を登録する（GAS 版フォームの「＋ 新規取引先」）
--
--   取引先マスタへの直接の登録は admin 以上（003 の RLS）。
--   GAS 版では請求書を作る人が新規取引先をその場で登録できたため、
--   この関数に限って member 以上に許す。登録できるのは請求先（is_customer）としてだけで、
--   既存の取引先を書き換えることはできない。同じ名前の取引先があればそれを返す。
-- -----------------------------------------------------------------------------

create or replace function app.register_partner_for_invoice(
  target_organization_id uuid,
  partner_name           text,
  partner_department     text,
  partner_contact_name   text,
  partner_honorific      text,
  partner_category       text,
  partner_email          text,
  partner_cc             text[],
  partner_payment_term_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id   uuid;
  actor_role app.member_role;
  found_id   uuid;
  new_id     uuid;
  addr       text;
  cleaned_cc text[] := '{}';
  clean_name text := btrim(coalesce(partner_name, ''));
  clean_mail text := nullif(lower(btrim(coalesce(partner_email, ''))), '');
begin
  select member_id, member_role into actor_id, actor_role from app.current_member(target_organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if clean_name = '' then
    return jsonb_build_object('ok', false, 'reason', 'partner_name_required');
  end if;

  -- 同じ名前の取引先がすでにあれば、それを使う（二重登録しない）
  select id into found_id from public.partners
   where organization_id = target_organization_id and name = clean_name and deleted_at is null;
  if found_id is not null then
    return jsonb_build_object('ok', true, 'partner_id', found_id, 'created', false);
  end if;

  if clean_mail is not null and clean_mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', clean_mail);
  end if;

  foreach addr in array coalesce(partner_cc, '{}') loop
    addr := lower(btrim(addr));
    if addr = '' then continue; end if;
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', addr);
    end if;
    if not (addr = any(cleaned_cc)) then cleaned_cc := cleaned_cc || addr; end if;
  end loop;

  if partner_honorific is not null and btrim(partner_honorific) <> ''
     and btrim(partner_honorific) not in ('御中', '様') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_honorific');
  end if;

  if partner_payment_term_id is not null and not exists (
    select 1 from public.payment_terms t
     where t.id = partner_payment_term_id and t.organization_id = target_organization_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_payment_term');
  end if;

  insert into public.partners (
    organization_id, name, department, contact_name, honorific, category,
    email, cc_emails, payment_term_id, is_customer, created_by, updated_by
  ) values (
    target_organization_id, clean_name,
    nullif(btrim(coalesce(partner_department, '')), ''),
    nullif(btrim(coalesce(partner_contact_name, '')), ''),
    nullif(btrim(coalesce(partner_honorific, '')), ''),
    nullif(btrim(coalesce(partner_category, '')), ''),
    clean_mail, cleaned_cc, partner_payment_term_id, true, auth.uid(), auth.uid()
  )
  returning id into new_id;

  return jsonb_build_object('ok', true, 'partner_id', new_id, 'created', true);
end;
$$;

comment on function app.register_partner_for_invoice is
  '請求書の作成画面から請求先を新規登録する（member 以上）。同名があればそれを返す。';

revoke execute on function app.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) from public, anon;
grant execute on function app.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) to authenticated;

create or replace function public.register_partner_for_invoice(
  target_organization_id uuid, partner_name text, partner_department text, partner_contact_name text,
  partner_honorific text, partner_category text, partner_email text, partner_cc text[],
  partner_payment_term_id uuid
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.register_partner_for_invoice(target_organization_id, partner_name, partner_department,
    partner_contact_name, partner_honorific, partner_category, partner_email, partner_cc,
    partner_payment_term_id);
$$;

revoke execute on function public.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) from public, anon;
grant execute on function public.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 016_bank_accounts.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 016_bank_accounts.sql
--   振込先口座を複数登録できるようにし、請求書ごとに選べるようにする。
--
-- 【なぜテーブルに移すのか】
--   これまで振込先は organization_settings の 5 つの key（銀行名・支店・種別・
--   口座番号・名義）に 1 組だけ持っていた。会社が複数の口座を使い分ける場合、
--   請求書を出すたびに会社設定を書き換えることになり、
--   「書き換え忘れたまま別の口座で請求した」という事故が起きる。
--
-- 【請求書に凍結する】
--   どの口座で請求したかは、取引の記録そのものである。
--   口座を後から編集・削除しても、過去の請求書の振込先は変わってはならない。
--   そのため請求先（bill_to_snapshot）と同じく、保存時点の内容を
--   bank_snapshot として請求書に焼き付ける。
--   bank_account_id は「どの口座を選んだか」を辿るためだけに持つ。
--
-- 【削除は論理削除】
--   過去の請求書から参照されるため、行は消さない（要件・コーディング規約）。
--   画面上は一覧から消え、新規の請求書では選べなくなる。
-- =============================================================================

create table public.bank_accounts (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- 画面で見分けるための名前。例「メイン口座」「売上入金用」
  label           text not null,

  bank_name       text not null,
  bank_branch     text not null,
  account_type    text not null,
  account_number  text not null,
  account_holder  text not null,

  -- 請求書を作るときに最初から選ばれている口座。組織に 1 つだけ。
  is_default      boolean not null default false,
  sort_order      integer not null default 0,
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint bank_accounts_account_type_valid
    check (account_type in ('ordinary', 'checking')),
  -- 口座番号は数字のみ。ハイフンや全角が混ざると振込時に弾かれる
  constraint bank_accounts_account_number_format
    check (account_number ~ '^[0-9]{1,10}$')
);

comment on table public.bank_accounts is
  '振込先口座。複数登録でき、請求書ごとに選ぶ。削除は論理削除（過去の請求書から参照されるため）。';

comment on column public.bank_accounts.is_default is
  '請求書の作成画面で最初から選ばれている口座。組織に 1 つだけ（部分一意インデックスで保証）。';

-- 既定の口座は組織に 1 つだけ
create unique index bank_accounts_single_default
  on public.bank_accounts (organization_id)
  where is_default and deleted_at is null;

create index bank_accounts_org_idx
  on public.bank_accounts (organization_id, sort_order)
  where deleted_at is null;

create trigger bank_accounts_set_updated_at
  before update on public.bank_accounts
  for each row execute function app.set_updated_at();

alter table public.bank_accounts enable row level security;
alter table public.bank_accounts force row level security;

revoke all on public.bank_accounts from anon, authenticated;
grant select, insert, update on public.bank_accounts to authenticated;

-- 閲覧は全メンバー（請求書を作るときに選ぶため）
create policy bank_accounts_select on public.bank_accounts
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 登録・変更・論理削除は admin 以上（マスタ管理と同じ扱い）
create policy bank_accounts_insert on public.bank_accounts
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy bank_accounts_update on public.bank_accounts
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- -----------------------------------------------------------------------------
-- これまでの会社設定にあった振込先を 1 件目として引き継ぐ
--   銀行名が入っている組織だけが対象。空の組織には何も作らない。
-- -----------------------------------------------------------------------------

insert into public.bank_accounts
  (organization_id, label, bank_name, bank_branch, account_type,
   account_number, account_holder, is_default, sort_order)
select
  s.organization_id,
  'メイン口座',
  coalesce(nullif(btrim(s.bank_name), ''), '（未設定）'),
  coalesce(nullif(btrim(s.bank_branch), ''), '（未設定）'),
  case when s.account_type in ('ordinary', 'checking') then s.account_type else 'ordinary' end,
  -- 数字以外が混ざっていた場合は取り除く。空になったら 0 を入れて人が直せるようにする
  coalesce(nullif(regexp_replace(coalesce(s.account_number, ''), '[^0-9]', '', 'g'), ''), '0'),
  coalesce(nullif(btrim(s.account_holder), ''), '（未設定）'),
  true,
  0
from (
  select
    organization_id,
    max(value #>> '{}') filter (where key = 'bank_name')           as bank_name,
    max(value #>> '{}') filter (where key = 'bank_branch')         as bank_branch,
    max(value #>> '{}') filter (where key = 'bank_account_type')   as account_type,
    max(value #>> '{}') filter (where key = 'bank_account_number') as account_number,
    max(value #>> '{}') filter (where key = 'bank_account_holder') as account_holder
  from public.organization_settings
  group by organization_id
) s
where nullif(btrim(coalesce(s.bank_name, '')), '') is not null;

-- -----------------------------------------------------------------------------
-- 請求書に振込先を持たせる
-- -----------------------------------------------------------------------------

alter table public.invoices
  add column if not exists bank_account_id uuid references public.bank_accounts (id),
  add column if not exists bank_snapshot jsonb;

comment on column public.invoices.bank_snapshot is
  '保存時点の振込先。口座を後から編集・削除しても、過去の請求書の振込先は変わらない。';

-- 送信済みの請求書は振込先も変更できない
create or replace function app.guard_invoice_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'sent' then
    if new.invoice_number  is distinct from old.invoice_number
    or new.partner_id      is distinct from old.partner_id
    or new.bill_to_snapshot is distinct from old.bill_to_snapshot
    or new.bank_snapshot   is distinct from old.bank_snapshot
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
    or new.recipients      is distinct from old.recipients
    or new.cc              is distinct from old.cc
    or new.status          is distinct from old.status then
      raise exception
        'invoice % has been sent and cannot be modified; issue a correction with a new number instead',
        old.invoice_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'invoice % has been discarded and cannot be reactivated', old.invoice_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 口座の論理削除（既定の口座は、他の口座を既定にしてからでないと消せない）
-- -----------------------------------------------------------------------------

create or replace function app.delete_bank_account(target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  acc        public.bank_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  remaining  integer;
begin
  select * into acc from public.bank_accounts where id = target_id for update;
  if not found or acc.deleted_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(acc.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 最後の 1 つは消させない。振込先が無いと請求書を出せなくなる。
  select count(*) into remaining
    from public.bank_accounts
   where organization_id = acc.organization_id
     and deleted_at is null
     and id <> target_id;

  if remaining = 0 then
    return jsonb_build_object('ok', false, 'reason', 'last_account');
  end if;

  update public.bank_accounts
     set deleted_at = now(),
         is_default = false,
         updated_by = auth.uid()
   where id = target_id;

  -- 既定を消した場合は、残りのうち並び順が先頭のものを既定にする。
  -- 既定が無い状態にすると、請求書の作成画面で何も選ばれていない状態になる。
  if acc.is_default then
    update public.bank_accounts
       set is_default = true
     where id = (
       select id from public.bank_accounts
        where organization_id = acc.organization_id and deleted_at is null
        order by sort_order, created_at
        limit 1
     );
  end if;

  return jsonb_build_object('ok', true, 'was_default', acc.is_default);
end;
$$;

comment on function app.delete_bank_account is
  '振込先口座を論理削除する。最後の 1 つは消せない。既定を消したときは残りの先頭を既定にする。';

create or replace function public.delete_bank_account(target_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_bank_account(target_id);
$$;

revoke execute on function app.delete_bank_account(uuid) from public, anon;
revoke execute on function public.delete_bank_account(uuid) from public, anon;
grant execute on function app.delete_bank_account(uuid) to authenticated;
grant execute on function public.delete_bank_account(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 既定の口座を切り替える（1 つだけという制約を満たしたまま入れ替える）
-- -----------------------------------------------------------------------------

create or replace function app.set_default_bank_account(target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  acc        public.bank_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into acc from public.bank_accounts where id = target_id for update;
  if not found or acc.deleted_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(acc.organization_id);
  if actor_id is null or app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 先に全部を false にしてから 1 つだけ true にする。
  -- 逆順にすると部分一意インデックスに引っかかる。
  update public.bank_accounts
     set is_default = false, updated_by = auth.uid()
   where organization_id = acc.organization_id and is_default and deleted_at is null;

  update public.bank_accounts
     set is_default = true, updated_by = auth.uid()
   where id = target_id;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.set_default_bank_account(target_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_default_bank_account(target_id);
$$;

revoke execute on function app.set_default_bank_account(uuid) from public, anon;
revoke execute on function public.set_default_bank_account(uuid) from public, anon;
grant execute on function app.set_default_bank_account(uuid) to authenticated;
grant execute on function public.set_default_bank_account(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 請求書に焼き付ける振込先の形
--   1 か所で作ることで、新規作成と修正で中身がずれないようにする。
-- -----------------------------------------------------------------------------

create or replace function app.bank_snapshot(acc public.bank_accounts)
returns jsonb
language plpgsql
immutable
as $$
begin
  -- 口座が 1 件も登録されていない組織では、振込先なしの請求書になる。
  -- （PDF には振込先の行が出ない。会社設定が空のときの従来の挙動と同じ）
  if acc.id is null then
    return null;
  end if;

  return jsonb_build_object(
    'label',          acc.label,
    'bank_name',      acc.bank_name,
    'bank_branch',    acc.bank_branch,
    'account_type',   acc.account_type,
    'account_number', acc.account_number,
    'account_holder', acc.account_holder
  );
end;
$$;

revoke execute on function app.bank_snapshot(public.bank_accounts) from public, anon;
grant execute on function app.bank_snapshot(public.bank_accounts) to authenticated;

-- -----------------------------------------------------------------------------
-- app.save_invoice に振込先の指定を足す
--   引数が増えるので、古い版を先に消す（同名 2 つだと呼び出しが曖昧になる）。
-- -----------------------------------------------------------------------------

drop function if exists public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz);
drop function if exists app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz);

create or replace function app.save_invoice(
  target_invoice_id uuid,
  target_partner_id uuid,
  target_issue_date date,
  target_due_date   date,
  target_subject    text,
  target_note       text,
  target_items      jsonb,
  target_send_mode  text        default 'now',
  target_send_at    timestamptz default null,
  target_bank_account_id uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p            public.partners%rowtype;
  inv          public.invoices%rowtype;
  actor_id     uuid;
  actor_role   app.member_role;
  item         jsonb;
  line_no      integer := 0;
  q            numeric;
  price        bigint;
  rate         integer;
  item_name    text;
  prefix       text;
  rounding     text;
  seq          integer;
  number_text  text;
  snapshot     jsonb;
  bank         public.bank_accounts%rowtype;
  bank_json    jsonb;
  bank_id      uuid;
  default_to   text[];
  default_cc   text[];
  send_mode    text := coalesce(nullif(btrim(coalesce(target_send_mode, '')), ''), 'now');
  send_at      timestamptz;
  b10 bigint; b8 bigint; b0 bigint; t10 bigint; t8 bigint;
begin
  -- ── 取引先と呼び出し元 ────────────────────────────────────
  select * into p from public.partners where id = target_partner_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'partner_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(p.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 入力の検査 ──────────────────────────────────────────
  if target_subject is null or btrim(target_subject) = '' then
    return jsonb_build_object('ok', false, 'reason', 'subject_required');
  end if;
  if target_issue_date is null or target_due_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_items is null or jsonb_typeof(target_items) <> 'array'
     or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if send_mode not in ('now', 'schedule') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_mode');
  end if;
  -- 「日時を指定して予約」なのに日時が無ければ受け付けない（GAS 版は黙って今すぐ扱いにしていた）
  if send_mode = 'schedule' and target_send_at is null then
    return jsonb_build_object('ok', false, 'reason', 'send_at_required');
  end if;
  send_at := case when send_mode = 'schedule' then target_send_at else null end;

  if jsonb_array_length(target_items) > 200 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  for item in select * from jsonb_array_elements(target_items) loop
    line_no := line_no + 1;
    begin
      item_name := btrim(item ->> 'name');
      q     := (item ->> 'quantity')::numeric;
      price := (item ->> 'unit_price')::bigint;
      rate  := coalesce((item ->> 'tax_rate')::integer, 10);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', line_no);
    end;

    if item_name is null or item_name = '' or q is null or price is null
       or q <= 0 or q <> round(q, 3) or rate not in (0, 8, 10) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', line_no);
    end if;
  end loop;

  -- ── 会社設定 ────────────────────────────────────────────
  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = p.organization_id and key = 'invoice_number_prefix'), 'INV')
    into prefix;
  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = p.organization_id and key = 'tax_round'), 'round')
    into rounding;

  if prefix !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_prefix');
  end if;
  if rounding not in ('ceil', 'floor', 'round') then
    rounding := 'round';
  end if;

  -- ── 振込先 ──────────────────────────────────────────────
  --   請求書ごとに選ぶ。指定が無ければ既定の口座を使う。
  --   どの口座で請求したかは取引の記録そのものなので、
  --   選んだ口座の内容を bank_snapshot として請求書に凍結する。
  --   口座を後から編集・削除しても、過去の請求書の振込先は変わらない。
  if target_bank_account_id is not null then
    select * into bank from public.bank_accounts
     where id = target_bank_account_id
       and organization_id = p.organization_id
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'bank_account_not_found');
    end if;
  end if;

  -- 宛名は保存時点で凍結する。後で取引先マスタが変わっても請求書は変わらない。
  snapshot := jsonb_build_object(
    'name', p.name,
    'department', p.department,
    'contact_name', p.contact_name,
    'honorific', p.honorific,
    'email', p.email,
    'postal_code', p.postal_code,
    'address', p.address
  );
  default_to := case when p.email is null or btrim(p.email) = '' then '{}'::text[]
                     else array[btrim(p.email)] end;
  default_cc := coalesce(p.cc_emails, '{}'::text[]);

  -- ── 新規：採番して作る ────────────────────────────────────
  if target_invoice_id is null then
    if target_bank_account_id is null then
      select * into bank from public.bank_accounts
       where organization_id = p.organization_id and deleted_at is null
       order by is_default desc, sort_order, created_at
       limit 1;
    end if;
    bank_id   := bank.id;
    bank_json := app.bank_snapshot(bank);

    seq := app.next_invoice_sequence(p.organization_id, extract(year from target_issue_date)::integer);
    number_text := prefix || '-' || extract(year from target_issue_date)::integer || '-' || lpad(seq::text, 4, '0');

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, bank_account_id, bank_snapshot,
      recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, number_text, seq, extract(year from target_issue_date)::integer,
      p.id, snapshot, bank_id, bank_json,
      default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号は据え置き、承認・予約・PDF は取り消す ─────────
  else
    select * into inv from public.invoices where id = target_invoice_id for update;
    if not found or inv.organization_id <> p.organization_id then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    if inv.status not in ('pending_approval', 'approved', 'scheduled') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'current_status', inv.status);
    end if;
    -- 承認後の修正は承認者だけが行える（承認を取り消すことになるため）
    if inv.status <> 'pending_approval' and app.role_rank(actor_role) < app.role_rank('admin') then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
    end if;

    -- 振込先の指定が無く、すでに凍結済みの振込先があるなら、それを動かさない。
    -- 「件名を直しただけで振込先が既定に戻っていた」を防ぐ。
    if target_bank_account_id is null and inv.bank_snapshot is not null then
      bank_id   := inv.bank_account_id;
      bank_json := inv.bank_snapshot;
    else
      if target_bank_account_id is null then
        select * into bank from public.bank_accounts
         where organization_id = p.organization_id and deleted_at is null
         order by is_default desc, sort_order, created_at
         limit 1;
      end if;
      bank_id   := bank.id;
      bank_json := app.bank_snapshot(bank);
    end if;

    update public.invoices
       set partner_id       = p.id,
           bill_to_snapshot = snapshot,
           bank_account_id  = bank_id,
           bank_snapshot    = bank_json,
           recipients       = case when inv.partner_id = p.id then inv.recipients else default_to end,
           cc               = case when inv.partner_id = p.id then inv.cc else default_cc end,
           requested_send_mode = send_mode,
           requested_send_at   = send_at,
           issue_date       = target_issue_date,
           due_date         = target_due_date,
           subject          = btrim(target_subject),
           note             = nullif(btrim(coalesce(target_note, '')), ''),
           status           = 'pending_approval',
           approved_by      = null,
           approved_at      = null,
           scheduled_at     = null,
           pdf_file_id      = null,
           send_error       = null,
           tax_round        = rounding,
           updated_by       = auth.uid()
     where id = inv.id
    returning * into inv;

    delete from public.invoice_items where invoice_id = inv.id;
  end if;

  -- 取引先一覧を「最近使った順」に並べるため（GAS 版の 最終利用日）
  update public.partners set last_used_at = now() where id = p.id;

  -- ── 明細を入れて、金額を計算する ─────────────────────────
  line_no := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    line_no := line_no + 1;
    q     := (item ->> 'quantity')::numeric;
    price := (item ->> 'unit_price')::bigint;
    rate  := coalesce((item ->> 'tax_rate')::integer, 10);

    insert into public.invoice_items
      (organization_id, invoice_id, line_no, name, quantity, unit_price, tax_rate, line_amount)
    values
      (inv.organization_id, inv.id, line_no, btrim(item ->> 'name'), q, price, rate,
       floor(q * price)::bigint);
  end loop;

  select coalesce(sum(line_amount) filter (where tax_rate = 10), 0),
         coalesce(sum(line_amount) filter (where tax_rate = 8), 0),
         coalesce(sum(line_amount) filter (where tax_rate = 0), 0)
    into b10, b8, b0
    from public.invoice_items
   where invoice_id = inv.id;

  -- 税率ごとに 1 回だけ端数処理する（行ごとに計算して合算しない）
  t10 := app.round_div(b10 * 10, 100, rounding);
  t8  := app.round_div(b8 * 8, 100, rounding);

  update public.invoices
     set subtotal_10 = b10, tax_10 = t10,
         subtotal_8 = b8, tax_8 = t8,
         subtotal_exempt = b0,
         total = b10 + b8 + b0 + t10 + t8
   where id = inv.id;

  return jsonb_build_object(
    'ok', true,
    'invoice_id', inv.id,
    'invoice_number', inv.invoice_number,
    'total', b10 + b8 + b0 + t10 + t8,
    'created', target_invoice_id is null
  );
end;
$$;

comment on function app.save_invoice is
  '請求書を作成・修正する。金額は明細から DB が計算する。新規作成時に採番し、修正しても番号は変えない。振込先は保存時点の内容を凍結する。';

create or replace function public.save_invoice(
  target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date,
  target_subject text, target_note text, target_items jsonb,
  target_send_mode text default 'now', target_send_at timestamptz default null,
  target_bank_account_id uuid default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_invoice(target_invoice_id, target_partner_id, target_issue_date, target_due_date,
                          target_subject, target_note, target_items, target_send_mode, target_send_at,
                          target_bank_account_id);
$$;

revoke execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  from public, anon;
revoke execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  from public, anon;
grant execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  to authenticated;
grant execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 017_received_invoice_dismiss.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 017_received_invoice_dismiss.sql
--   受領請求書を「対象外」にできるようにする。
--
-- 【なぜ必要か】
--   メール転送で受け取る仕組みでは、受信アドレスに届いたメールが
--   すべて 1 件として登録される（請求書以外の連絡・広告メールも含む）。
--   これは「請求書を取りこぼさない」ための意図的な設計で、
--   AI に請求書かどうかを判定させて自動で捨てる作りにはしていない。
--   誤って本物の請求書を捨てると、支払いが落ちて取引先に迷惑がかかる。
--
--   そのため、取り込みは広く受け、**人が 1 クリックで一覧から外す**形にする。
--
-- 【消さずに残す】
--   行は削除しない（要件・コーディング規約）。dismissed_at を入れるだけにし、
--   「なぜ請求書でないと判断したか」を dismiss_reason に残す。
--   後から見た人が確かめられ、間違えたら戻せる。
--
-- 【外せるのは未確認のものだけ】
--   確認済・支払済は会計上の記録なので、対象外にはできない。
--   必要なら「確認を取り消す」で未確認に戻してから外す。
-- =============================================================================

alter table public.received_invoices
  add column if not exists dismissed_at   timestamptz,
  add column if not exists dismissed_by   uuid references public.organization_members (id),
  add column if not exists dismiss_reason text;

comment on column public.received_invoices.dismissed_at is
  '請求書ではないと判断して一覧から外した日時。削除はしない（記録を残す）。';

comment on column public.received_invoices.dismiss_reason is
  '対象外にした理由。後から見た人が判断を確かめられるように必須とする。';

-- 一覧は「対象外でないもの」を受領日の新しい順に出す
create index if not exists received_invoices_active_idx
  on public.received_invoices (organization_id, received_at desc)
  where dismissed_at is null;

-- -----------------------------------------------------------------------------
-- 状態の見張りに「対象外」の規則を足す
--   1. 外せるのは未確認のものだけ
--   2. 理由が空なら外せない
--   3. 対象外のまま確認済・支払済にはできない
--   4. 戻すときは理由と実行者を消す
-- -----------------------------------------------------------------------------

create or replace function app.guard_received_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
begin
  if new.organization_id is distinct from old.organization_id
     or new.source      is distinct from old.source
     or new.file_id     is distinct from old.file_id
     or new.raw_email   is distinct from old.raw_email
     or new.received_at is distinct from old.received_at
     or new.sender_email is distinct from old.sender_email
     or new.inbound_email_id is distinct from old.inbound_email_id
     or new.inbound_attachment_key is distinct from old.inbound_attachment_key then
    raise exception '受領請求書の受信記録と原本は変更できません';
  end if;

  if old.status = 'paid' then
    if new.status <> 'paid'
       or (to_jsonb(new) - array['note', 'updated_at', 'updated_by'])
          is distinct from (to_jsonb(old) - array['note', 'updated_at', 'updated_by']) then
      raise exception '支払済の受領請求書は変更できません（備考のみ変更できます）';
    end if;
    new.updated_by := auth.uid();
    return new;
  end if;

  -- ── 対象外（請求書ではないメール）──────────────────────────
  --   メール転送では、請求書以外のメールも 1 件として登録される（取りこぼさないため）。
  --   それを一覧から外せるようにする。行は消さず、理由を残して戻せるようにする。
  if new.dismissed_at is distinct from old.dismissed_at then
    if new.dismissed_at is not null then
      -- 未確認のものだけを外せる。確認済・支払済は会計上の記録なので外させない
      if old.status <> 'unconfirmed' or new.status <> 'unconfirmed' then
        raise exception '確認済・支払済の受領請求書は対象外にできません。先に確認を取り消してください';
      end if;
      -- 「なぜ請求書でないと判断したか」が残らないと、後から見た人が確かめられない
      if coalesce(btrim(new.dismiss_reason), '') = '' then
        raise exception '対象外にする理由を入力してください';
      end if;
      select member_id into actor_id from app.current_member(new.organization_id);
      new.dismissed_by := actor_id;
      new.dismissed_at := now();
    else
      new.dismissed_by   := null;
      new.dismiss_reason := null;
    end if;
  end if;

  -- 対象外のまま確認済・支払済にはできない（先に戻してから確認する）
  if new.dismissed_at is not null and new.status <> 'unconfirmed' then
    raise exception '対象外の受領請求書は確認済にできません。「対象外から戻す」を押してから確認してください';
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'unconfirmed' and new.status = 'confirmed') or
      (old.status = 'confirmed'   and new.status = 'paid') or
      (old.status = 'confirmed'   and new.status = 'unconfirmed')
    ) then
      raise exception '受領請求書の状態を % から % には変更できません', old.status, new.status;
    end if;
  end if;

  -- 確認済のまま内容を変えることはできない（確認した内容と記録が食い違う）
  if old.status = 'confirmed' and new.status in ('confirmed', 'paid')
     and (new.partner_id         is distinct from old.partner_id
       or new.amount             is distinct from old.amount
       or new.issue_date         is distinct from old.issue_date
       or new.due_date           is distinct from old.due_date
       or new.invoice_number_raw is distinct from old.invoice_number_raw
       or new.issuer_name_raw    is distinct from old.issuer_name_raw) then
    raise exception '確認済の内容は変更できません。「確認を取り消す」で未確認に戻してから修正してください';
  end if;

  if new.status = 'confirmed' and old.status = 'unconfirmed' then
    if new.amount is null or new.amount <= 0 or new.due_date is null then
      raise exception '金額と支払期日を入力してから確認済にしてください';
    end if;
    select member_id into actor_id from app.current_member(new.organization_id);
    new.confirmed_by := actor_id;
    new.confirmed_at := now();
  elsif new.status = 'unconfirmed' then
    new.confirmed_by := null;
    new.confirmed_at := null;
  elsif new.status = 'confirmed' then
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  elsif new.status = 'paid' then
    if new.paid_on is null then
      raise exception '支払日を入力してください';
    end if;
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  end if;

  if new.status <> 'paid' then
    new.paid_on := null;
    new.payment_method := null;
  end if;

  new.updated_by := auth.uid();
  return new;
end;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 018_performance.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 018_performance.sql
--   実績管理（稼働日と実績明細、現場・キャリアのマスタ、提出設定）。
--
-- 【なぜ「1 人 1 日」と「明細」を分けるのか】
--   移植元のシステムは「1 人 × 1 日 = 1 レコード」に 3 キャリア分の実績を
--   持っていた。1 人が同じ日に複数の現場で稼働すると、件数は合算されるが
--   現場・クライアントは最後のものだけが残り、内訳が失われていた。
--   どこで何件取ったかは事実そのものであり、合算値から復元する方法は無い。
--
--   そのため請求書（invoices / invoice_items）と同じ親子構造にする。
--     performance_days    1 人 × 1 日。稼働したかどうかを持つ
--     performance_entries キャリア × 現場 × クライアントごとの実績
--
--   「1 人の 1 日の稼働日数は 1 日」は部分一意インデックスで DB が保証する。
--   1 日に 3 明細あっても稼働人日は 1 である。
--
-- 【未提出と「稼働なし」を区別する】
--   移植元では worked = false を送っても未提出と区別できなかった。
--     行が無い                  = 未提出
--     行があり worked = false   = 稼働なしを正式に提出
--     行があり worked = true    = 稼働ありで提出
--
-- 【キャリアはマスタ、実績項目は固定列】
--   扱うキャリアは会社によって違い、増えることもある（要件: 会社固有の値を
--   コードに書かない）。一方で実績項目（MNP・新規・UP・クレカ・でんき・光）は
--   業種の構造に近く、変わる頻度が桁違いに低い。
--   そのためキャリアはマスタ表、実績項目は固定の 6 列とし、
--   「このキャリアでどの項目を使うか」はキャリアマスタの boolean で持つ。
--
-- 【キャリアと現場の矛盾を DB で拒否する】
--   現場は「現場A / docomo」と「現場A / KDDI」が別物である。
--   明細が carrier_id と site_id を別々に持つと、
--   「明細は KDDI、現場は docomo の現場A」という矛盾した行が作れてしまう。
--   集計が静かに狂うため、複合外部キー (site_id, carrier_id) で DB が拒否する。
--
-- 【生産性はここで計算しない】
--   このファイルのビューは「件数」と「稼働人日」を整数で返すだけにする。
--   割り算（生産性）はアプリのドメイン層で表示直前に 1 回だけ行う。
--   SQL で割ると丸めが各所に散り、画面と CSV で値が食い違う。
--
-- 【日付は JST で判定する】
--   Supabase の既定タイムゾーンは UTC なので、current_date は朝 9 時より前の
--   JST の日付と 1 日ずれる。朝に当日分を入力したスタッフが
--   「未来の日付」で弾かれるため、日付の判定には app.today_jst() を使う。
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 共通: JST の今日
--   既存コードが todayInJst() を各画面で定義しているのと同じ意図を DB 側に置く。
-- -----------------------------------------------------------------------------

create or replace function app.today_jst()
returns date
language sql
stable
as $$
  select (now() at time zone 'Asia/Tokyo')::date;
$$;

comment on function app.today_jst is
  'JST の今日。Supabase の既定タイムゾーンは UTC なので current_date は使わない。';

revoke execute on function app.today_jst() from public, anon;
grant execute on function app.today_jst() to authenticated;


-- =============================================================================
-- 1. キャリアマスタ
-- =============================================================================

create table public.performance_carriers (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- 画面やCSVの並び・突き合わせに使う識別子。例 'docomo'
  code            text not null,
  name            text not null,
  sort_order      integer not null default 0,
  is_active       boolean not null default true,

  -- このキャリアで入力させる実績項目。false の項目は入力欄ごと出さない。
  -- 例: docomo はクレカ・でんき・光を扱わない
  uses_mnp        boolean not null default true,
  uses_new        boolean not null default true,
  uses_up         boolean not null default true,
  uses_card       boolean not null default false,
  uses_denki      boolean not null default false,
  uses_hikari     boolean not null default false,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_carriers_code_format
    check (code ~ '^[a-z0-9_]{1,32}$'),
  constraint performance_carriers_name_present
    check (btrim(name) <> ''),
  -- 1 つも項目を使わないキャリアは入力できないため意味がない
  constraint performance_carriers_any_item
    check (uses_mnp or uses_new or uses_up or uses_card or uses_denki or uses_hikari)
);

comment on table public.performance_carriers is
  '実績のキャリアマスタ。会社ごとに登録する（扱うキャリアは会社によって違い、増えることもある）。削除せず is_active で無効化する。';

comment on column public.performance_carriers.uses_card is
  'このキャリアでクレカを入力させるか。false なら入力欄を出さない（docomo など）。';

create unique index performance_carriers_code_unique
  on public.performance_carriers (organization_id, code);

create index performance_carriers_org_idx
  on public.performance_carriers (organization_id, sort_order)
  where is_active;

create trigger performance_carriers_set_updated_at
  before update on public.performance_carriers
  for each row execute function app.set_updated_at();

alter table public.performance_carriers enable row level security;
alter table public.performance_carriers force row level security;

revoke all on public.performance_carriers from anon, authenticated;
grant select, insert, update on public.performance_carriers to authenticated;

-- 閲覧は全メンバー（実績を登録するときに選ぶため）
create policy performance_carriers_select on public.performance_carriers
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 登録・変更は admin 以上（取引先・経費の分類・振込先と同じ扱い）
create policy performance_carriers_insert on public.performance_carriers
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_carriers_update on public.performance_carriers
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 2. 現場マスタ
-- =============================================================================

create table public.performance_sites (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  carrier_id      uuid not null references public.performance_carriers (id) on delete restrict,
  name            text not null,
  is_active       boolean not null default true,
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_sites_name_present check (btrim(name) <> '')
);

comment on table public.performance_sites is
  '実績の現場マスタ。同名でもキャリアが違えば別の現場（「現場A / docomo」と「現場A / KDDI」は別物）。削除は論理削除。';

-- 同じ名前 + 同じキャリアは重複させない
create unique index performance_sites_name_unique
  on public.performance_sites (organization_id, name, carrier_id)
  where deleted_at is null;

-- performance_entries の複合外部キー (site_id, carrier_id) の受け皿。
-- これが無いと複合外部キーを張れない（参照先に一意制約が必要）。
create unique index performance_sites_id_carrier
  on public.performance_sites (id, carrier_id);

create index performance_sites_org_idx
  on public.performance_sites (organization_id, carrier_id)
  where deleted_at is null and is_active;

create trigger performance_sites_set_updated_at
  before update on public.performance_sites
  for each row execute function app.set_updated_at();

alter table public.performance_sites enable row level security;
alter table public.performance_sites force row level security;

revoke all on public.performance_sites from anon, authenticated;
grant select, insert, update on public.performance_sites to authenticated;

create policy performance_sites_select on public.performance_sites
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy performance_sites_insert on public.performance_sites
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_sites_update on public.performance_sites
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 3. 稼働日（1 人 × 1 日）
-- =============================================================================

create table public.performance_days (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  work_date       date not null,

  -- true = 稼働あり / false = 稼働なしを正式に提出
  -- 行が無い状態（未提出）と区別するために必要な列
  worked          boolean not null,
  note            text,

  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 誤入力の下限。未来日の禁止は app.today_jst() を使うため関数側で判定する
  constraint performance_days_date_floor check (work_date >= date '2020-01-01')
);

comment on table public.performance_days is
  '1 人 × 1 日の稼働。行が無い = 未提出、worked = false = 稼働なしを提出、worked = true = 稼働ありで提出。';

comment on column public.performance_days.worked is
  '稼働したかどうか。false の日に実績明細は持てない（トリガが拒否する）。';

-- 「1 人の 1 日の稼働日数は 1 日」をここで保証する。
-- where 句が無いと、論理削除した日を再登録できない。
create unique index performance_days_member_date_unique
  on public.performance_days (organization_id, member_id, work_date)
  where deleted_at is null;

create index performance_days_date_idx
  on public.performance_days (organization_id, work_date)
  where deleted_at is null;

create index performance_days_member_idx
  on public.performance_days (organization_id, member_id, work_date desc)
  where deleted_at is null;

create trigger performance_days_set_updated_at
  before update on public.performance_days
  for each row execute function app.set_updated_at();

alter table public.performance_days enable row level security;
alter table public.performance_days force row level security;

revoke all on public.performance_days from anon, authenticated;
grant select, insert, update on public.performance_days to authenticated;

-- 全件を見られるロールは組織全体、member は自分の分だけ。
-- created_by を含めるのは、代理入力した管理者が自分の入れた行を追えるようにするため
-- （既存の expenses_select と同じ考え方）。
create policy performance_days_select on public.performance_days
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or member_id = (select app.current_member_id(organization_id))
    or created_by = (select auth.uid())
  );

create policy performance_days_insert on public.performance_days
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'member')));

-- 編集できる期間（当日のみ本人 / 過去日は管理者）は関数とトリガで判定する。
-- ポリシーは「誰の行に触れるか」までを決める。
create policy performance_days_update on public.performance_days
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  )
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 4. 実績明細
-- =============================================================================

create table public.performance_entries (
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  id                  uuid primary key default gen_random_uuid(),

  performance_day_id  uuid not null references public.performance_days (id) on delete restrict,
  carrier_id          uuid not null references public.performance_carriers (id) on delete restrict,
  -- site_id は単独の外部キーを張らず、carrier_id との複合で張る（下記）
  site_id             uuid not null,
  client_id           uuid not null references public.partners (id) on delete restrict,

  mnp_count    integer not null default 0,
  new_count    integer not null default 0,
  up_count     integer not null default 0,
  card_count   integer not null default 0,
  denki_count  integer not null default 0,
  hikari_count integer not null default 0,

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid references public.users (id),
  updated_by   uuid references public.users (id),

  -- 選んだ現場のキャリアと、明細のキャリアが一致していることを DB が保証する。
  -- 列を揃えるだけでは「明細は KDDI、現場は docomo」という矛盾行が作れてしまう。
  constraint performance_entries_site_carrier_fk
    foreign key (site_id, carrier_id)
    references public.performance_sites (id, carrier_id) on delete restrict,

  constraint performance_entries_mnp_range    check (mnp_count    between 0 and 999),
  constraint performance_entries_new_range    check (new_count    between 0 and 999),
  constraint performance_entries_up_range     check (up_count     between 0 and 999),
  constraint performance_entries_card_range   check (card_count   between 0 and 999),
  constraint performance_entries_denki_range  check (denki_count  between 0 and 999),
  constraint performance_entries_hikari_range check (hikari_count between 0 and 999)
);

comment on table public.performance_entries is
  'その日の実績明細（キャリア × 現場 × クライアント）。同じ人・同じ日・同じキャリアでも複数持てる（内訳を失わないため）。編集は全削除 → 再挿入で行う。';

comment on constraint performance_entries_site_carrier_fk on public.performance_entries is
  '現場のキャリアと明細のキャリアの一致を DB で保証する。集計が静かに狂うのを防ぐ。';

create index performance_entries_day_idx
  on public.performance_entries (performance_day_id);

create index performance_entries_carrier_idx
  on public.performance_entries (organization_id, carrier_id);

create index performance_entries_site_idx
  on public.performance_entries (organization_id, site_id);

create index performance_entries_client_idx
  on public.performance_entries (organization_id, client_id);

create trigger performance_entries_set_updated_at
  before update on public.performance_entries
  for each row execute function app.set_updated_at();

alter table public.performance_entries enable row level security;
alter table public.performance_entries force row level security;

-- 明細の書き込みは app.save_performance_day() 経由のみ。
-- クライアントから直接入れられると、親の稼働日の状態と矛盾させられる。
-- 請求書の明細（invoice_items）と同じ扱い。
revoke all on public.performance_entries from anon, authenticated;
grant select on public.performance_entries to authenticated;

-- 親の稼働日が見えるかどうかは、親のポリシーが判定する
create policy performance_entries_select on public.performance_entries
  for select to authenticated
  using (
    exists (
      select 1 from public.performance_days d
       where d.id = performance_day_id
         and d.deleted_at is null
    )
  );


-- =============================================================================
-- 5. 提出設定
--
-- 【なぜ organization_members に列を足さないのか】
--   提出対象かどうかを判断するのは、現場を把握している管理者（admin）である。
--   しかし organization_members の UPDATE は RLS で owner 限定になっている
--   （メンバーの追加・ロール変更・停止という組織の根幹を守るための設計）。
--   運用レベルの機能のためにその境界に例外を作るべきではないため、
--   テーブルを分けて admin が編集できるようにする。
--   結果として「人ごとに提出する曜日を変える」ことも表現できる。
--
-- 【行が無いメンバーの扱い】
--   行が無い = 提出対象外。経理担当や閲覧専用の人を自動で未提出に並べないため。
--   ただしそれだけだと新入社員が提出対象に入らず、実績が抜けたまま
--   誰も気づかない。画面側で「提出設定が未設定のメンバー」を常に表示して
--   管理者に判断を促す。
-- =============================================================================

create table public.performance_submission_settings (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,

  is_required     boolean not null default true,
  -- 提出が必要な曜日。既定は毎日（休みの日は「稼働なし」を提出する運用）
  weekdays        text[] not null default '{mon,tue,wed,thu,fri,sat,sun}',
  -- 「○○現場のみ稼働」など、管理者が判断の根拠を残すための覚書
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_submission_weekdays_valid
    check (weekdays <@ array['mon','tue','wed','thu','fri','sat','sun']::text[]),
  -- 「対象なのに曜日が 0 件」は矛盾。対象から外すなら is_required を false にする
  constraint performance_submission_weekdays_present
    check (array_length(weekdays, 1) >= 1)
);

comment on table public.performance_submission_settings is
  '実績の提出設定。行が無いメンバーは提出対象外（画面側で「未設定」として管理者に促す）。admin が編集できるよう organization_members とは別に持つ。';

comment on column public.performance_submission_settings.weekdays is
  '提出が必要な曜日。既定は毎日。人によって出勤曜日が違う場合に外す。';

create unique index performance_submission_member_unique
  on public.performance_submission_settings (organization_id, member_id);

create index performance_submission_required_idx
  on public.performance_submission_settings (organization_id)
  where is_required;

create trigger performance_submission_settings_set_updated_at
  before update on public.performance_submission_settings
  for each row execute function app.set_updated_at();

alter table public.performance_submission_settings enable row level security;
alter table public.performance_submission_settings force row level security;

revoke all on public.performance_submission_settings from anon, authenticated;
grant select, insert, update on public.performance_submission_settings to authenticated;

-- 本人も「自分に提出義務があるか」を知る必要があるため、閲覧は全メンバー
create policy performance_submission_settings_select on public.performance_submission_settings
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy performance_submission_settings_insert on public.performance_submission_settings
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_submission_settings_update on public.performance_submission_settings
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 6. 不変条件を守るトリガ
-- =============================================================================

-- 稼働日: 同一性のある列は動かせない。稼働なしに戻すなら明細を先に消す。
create or replace function app.guard_performance_day()
returns trigger
language plpgsql
as $$
begin
  -- 誰の・いつの記録かは、作り直す以外の方法で変えてはならない。
  -- ここを許すと部分一意インデックスをすり抜けて二重登録ができてしまう。
  if new.member_id is distinct from old.member_id
  or new.work_date is distinct from old.work_date then
    raise exception 'performance_days: member_id and work_date cannot be changed'
      using errcode = 'restrict_violation';
  end if;

  -- 「稼働なし」に変えるなら、先に明細を消しておく必要がある
  if new.worked = false and old.worked = true then
    if exists (select 1 from public.performance_entries e where e.performance_day_id = new.id) then
      raise exception 'performance_days: cannot mark as not worked while entries exist'
        using errcode = 'restrict_violation';
    end if;
  end if;

  return new;
end;
$$;

comment on function app.guard_performance_day is
  '稼働日の同一性（本人・日付）を凍結し、明細がある日を「稼働なし」に戻せないようにする。';

create trigger performance_days_guard
  before update on public.performance_days
  for each row execute function app.guard_performance_day();


-- 明細: 親が「稼働あり」で、組織が一致していることを保証する。
create or replace function app.guard_performance_entry()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  d public.performance_days%rowtype;
begin
  select * into d from public.performance_days where id = new.performance_day_id;
  if not found then
    raise exception 'performance_entries: parent day not found'
      using errcode = 'foreign_key_violation';
  end if;

  if d.deleted_at is not null then
    raise exception 'performance_entries: parent day has been deleted'
      using errcode = 'restrict_violation';
  end if;

  -- 稼働なしの日に実績は存在しない
  if d.worked = false then
    raise exception 'performance_entries: cannot add entries to a day marked as not worked'
      using errcode = 'restrict_violation';
  end if;

  -- 組織をまたいだ行を作れないようにする。
  -- 現場・クライアント・キャリアの組織一致は app.save_performance_day() が検査する。
  if new.organization_id <> d.organization_id then
    raise exception 'performance_entries: organization mismatch with parent day'
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

comment on function app.guard_performance_entry is
  '明細の親が「稼働あり」で、組織が一致していることを保証する。';

create trigger performance_entries_guard
  before insert or update on public.performance_entries
  for each row execute function app.guard_performance_entry();


-- =============================================================================
-- 7. 稼働日と明細をまとめて保存する
--
-- 【なぜ関数にするのか】
--   稼働日と明細は 1 回の操作で整合していなければならない。
--   アプリから 2 回に分けて書くと、明細だけが残る・稼働日だけが残るといった
--   中途半端な状態が作れてしまう。請求書（app.save_invoice）と同じ扱いにする。
--
-- 【編集できる期間】
--   編集（登録済みの数字を直す）と新規登録（まだ出していない日を出す）は
--   リスクが違う。編集は一度出した数字が変わり月次集計が動くが、
--   新規登録は無かったものが増えるだけで既存の数字は動かない。
--     編集     … 当日のみ本人。過去日は管理者のみ
--     新規登録 … 3 日以内なら本人。それより前は管理者のみ
--   新規を当日に絞ると、入力し忘れを本人が片付けられず、
--   管理者が毎日「忘れた人」の代理入力をする運用になって続かない。
-- =============================================================================

-- 本人が未提出の過去日を登録できる日数。
-- 設定にせず固定しているのは、設定項目を増やさないため（必要になれば設定へ出す）。
create or replace function app.performance_submit_window_days()
returns integer language sql immutable as $$ select 3; $$;

create or replace function app.save_performance_day(
  target_day_id    uuid,
  target_member_id uuid,
  target_work_date date,
  target_worked    boolean,
  target_note      text,
  target_entries   jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m          public.organization_members%rowtype;
  day        public.performance_days%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
  is_self    boolean;
  days_ago   integer;
  entry      jsonb;
  idx        integer := 0;
  v_carrier  public.performance_carriers%rowtype;
  v_site     public.performance_sites%rowtype;
  v_client   public.partners%rowtype;
  n_mnp integer; n_new integer; n_up integer;
  n_card integer; n_denki integer; n_hikari integer;
  created    boolean;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');
  is_self  := (actor_id = target_member_id);

  -- 他人の実績を登録・修正できるのは管理者のみ
  if not is_admin and not is_self then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- ── 日付 ────────────────────────────────────────────────
  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  days_ago := app.today_jst() - target_work_date;

  if target_worked is null then
    return jsonb_build_object('ok', false, 'reason', 'worked_required');
  end if;

  -- ── 対象の行（編集か新規か） ───────────────────────────────
  if target_day_id is not null then
    select * into day from public.performance_days
     where id = target_day_id and deleted_at is null
     for update;
    if not found or day.organization_id <> org then
      return jsonb_build_object('ok', false, 'reason', 'day_not_found');
    end if;
    -- 本人・日付は動かせない（別の日にしたいなら新しく作る）
    if day.member_id <> target_member_id or day.work_date <> target_work_date then
      return jsonb_build_object('ok', false, 'reason', 'identity_change_not_allowed');
    end if;
  else
    -- 同じ人・同じ日が既にあるなら、新規ではなくそれを編集する
    select * into day from public.performance_days
     where organization_id = org
       and member_id = target_member_id
       and work_date = target_work_date
       and deleted_at is null
     for update;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'duplicate_day', 'performance_day_id', day.id
      );
    end if;
  end if;

  created := day.id is null;

  -- ── 編集できる期間 ───────────────────────────────────────
  if not is_admin then
    if created then
      -- 新規登録: 3 日以内なら本人が出せる
      if days_ago > app.performance_submit_window_days() then
        return jsonb_build_object('ok', false, 'reason', 'submit_window_closed');
      end if;
    else
      -- 編集: 当日のみ本人が直せる
      if days_ago > 0 then
        return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
      end if;
    end if;
  end if;

  -- ── 明細の形 ────────────────────────────────────────────
  if target_entries is null or jsonb_typeof(target_entries) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
  end if;

  if target_worked = false and jsonb_array_length(target_entries) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'entries_without_work');
  end if;

  if jsonb_array_length(target_entries) > 50 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_entries');
  end if;

  -- 先に全件を検査する（途中で失敗して一部だけ保存されるのを避ける）
  for entry in select * from jsonb_array_elements(target_entries) loop
    idx := idx + 1;

    select * into v_carrier from public.performance_carriers
     where id = (entry ->> 'carrier_id')::uuid and organization_id = org;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'carrier_not_found', 'index', idx);
    end if;

    select * into v_site from public.performance_sites
     where id = (entry ->> 'site_id')::uuid
       and organization_id = org
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'site_not_found', 'index', idx);
    end if;

    -- 複合外部キーでも弾かれるが、利用者に直せる理由を返すためここで見る
    if v_site.carrier_id <> v_carrier.id then
      return jsonb_build_object('ok', false, 'reason', 'site_carrier_mismatch', 'index', idx);
    end if;

    select * into v_client from public.partners
     where id = (entry ->> 'client_id')::uuid
       and organization_id = org
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used_by_carrier', 'index', idx);
    end if;
  end loop;

  -- ── 稼働日を作る / 直す ──────────────────────────────────
  if created then
    insert into public.performance_days
      (organization_id, member_id, work_date, worked, note, created_by, updated_by)
    values
      (org, target_member_id, target_work_date, target_worked,
       nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
    returning * into day;
  else
    -- 明細を先に消すのは、worked を false に落とすときにトリガへ掛からないため
    delete from public.performance_entries where performance_day_id = day.id;

    update public.performance_days
       set worked     = target_worked,
           note       = nullif(btrim(coalesce(target_note, '')), ''),
           updated_by = auth.uid()
     where id = day.id
    returning * into day;
  end if;

  -- ── 明細を入れ直す ───────────────────────────────────────
  for entry in select * from jsonb_array_elements(target_entries) loop
    insert into public.performance_entries (
      organization_id, performance_day_id, carrier_id, site_id, client_id,
      mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      (entry ->> 'client_id')::uuid,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      auth.uid(), auth.uid()
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'performance_day_id', day.id,
    'created', created,
    'entry_count', jsonb_array_length(target_entries)
  );
end;
$$;

comment on function app.save_performance_day is
  '稼働日と実績明細をまとめて保存する。明細は全削除 → 再挿入。編集は当日のみ本人、未提出の過去日の新規登録は 3 日以内なら本人。';

create or replace function public.save_performance_day(
  target_day_id uuid, target_member_id uuid, target_work_date date,
  target_worked boolean, target_note text, target_entries jsonb
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_performance_day(target_day_id, target_member_id, target_work_date,
                                  target_worked, target_note, target_entries);
$$;

revoke execute on function app.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  from public, anon;
revoke execute on function public.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  from public, anon;
grant execute on function app.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  to authenticated;
grant execute on function public.save_performance_day(uuid, uuid, date, boolean, text, jsonb)
  to authenticated;


-- =============================================================================
-- 8. 稼働日の論理削除
-- =============================================================================

create or replace function app.delete_performance_day(target_day_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  day        public.performance_days%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
begin
  select * into day from public.performance_days
   where id = target_day_id and deleted_at is null
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'day_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(day.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');

  -- 本人が消せるのは当日の自分の分だけ。それ以外は管理者。
  if not is_admin then
    if day.member_id <> actor_id then
      return jsonb_build_object('ok', false, 'reason', 'not_own_record');
    end if;
    if day.work_date <> app.today_jst() then
      return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
    end if;
  end if;

  -- 明細は親とともに残す（行は消さず、一覧から外れる）。
  -- 再登録できるよう、部分一意インデックスは deleted_at is null を条件にしている。
  update public.performance_days
     set deleted_at = now(),
         updated_by = auth.uid()
   where id = day.id;

  return jsonb_build_object('ok', true, 'performance_day_id', day.id);
end;
$$;

comment on function app.delete_performance_day is
  '稼働日を論理削除する。本人は当日の自分の分だけ、管理者は制限なし。同じ日を再登録できる。';

create or replace function public.delete_performance_day(target_day_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_performance_day(target_day_id);
$$;

revoke execute on function app.delete_performance_day(uuid) from public, anon;
revoke execute on function public.delete_performance_day(uuid) from public, anon;
grant execute on function app.delete_performance_day(uuid) to authenticated;
grant execute on function public.delete_performance_day(uuid) to authenticated;


-- =============================================================================
-- 9. 提出設定の保存
--   organization_members を触らないので、owner 限定の境界を越えない。
-- =============================================================================

create or replace function app.set_submission_setting(
  target_member_id   uuid,
  target_is_required boolean,
  target_weekdays    text[],
  target_note        text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m          public.organization_members%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  clean_days text[];
  setting_id uuid;
begin
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 重複と順序を整える。入力の揺れで制約に掛からないようにする。
  select array_agg(d order by idx) into clean_days
    from (
      select distinct on (w) w as d,
             array_position(array['mon','tue','wed','thu','fri','sat','sun']::text[], w) as idx
        from unnest(coalesce(target_weekdays, '{}'::text[])) as w
       where w = any (array['mon','tue','wed','thu','fri','sat','sun']::text[])
    ) s;

  clean_days := coalesce(clean_days, '{}'::text[]);

  -- 対象にするなら曜日が 1 つ以上必要。外すなら is_required を false にする。
  if target_is_required and array_length(clean_days, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'weekdays_required');
  end if;

  -- 対象外でも曜日は保存しておく（再び対象にしたときに設定が消えないようにする）
  if array_length(clean_days, 1) is null then
    clean_days := '{mon,tue,wed,thu,fri,sat,sun}'::text[];
  end if;

  insert into public.performance_submission_settings
    (organization_id, member_id, is_required, weekdays, note, created_by, updated_by)
  values
    (org, target_member_id, target_is_required, clean_days,
     nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
  on conflict (organization_id, member_id) do update
    set is_required = excluded.is_required,
        weekdays    = excluded.weekdays,
        note        = excluded.note,
        updated_by  = auth.uid()
  returning id into setting_id;

  return jsonb_build_object('ok', true, 'setting_id', setting_id);
end;
$$;

comment on function app.set_submission_setting is
  '実績の提出設定を保存する。admin 以上。organization_members を触らないため owner 限定の境界を越えない。';

create or replace function public.set_submission_setting(
  target_member_id uuid, target_is_required boolean,
  target_weekdays text[], target_note text
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_setting(target_member_id, target_is_required,
                                    target_weekdays, target_note);
$$;

revoke execute on function app.set_submission_setting(uuid, boolean, text[], text)
  from public, anon;
revoke execute on function public.set_submission_setting(uuid, boolean, text[], text)
  from public, anon;
grant execute on function app.set_submission_setting(uuid, boolean, text[], text)
  to authenticated;
grant execute on function public.set_submission_setting(uuid, boolean, text[], text)
  to authenticated;


-- =============================================================================
-- 10. 月次の集計
--
-- 【整数しか返さない】
--   生産性（件数 ÷ 稼働人日）はアプリのドメイン層で表示直前に 1 回だけ割る。
--   SQL で割ると丸めが各所に散り、画面と CSV で値が食い違う。
--
-- 【稼働人日の数え方】
--   worked = true の work_date のユニーク数。
--   1 日に 3 明細あっても 1 日である（明細との left join で行が増えても、
--   count(distinct work_date) なので影響を受けない）。
-- =============================================================================

create view public.v_performance_monthly_by_member
with (security_invoker = true) as
select
  d.organization_id,
  d.member_id,
  extract(year  from d.work_date)::integer as year,
  extract(month from d.work_date)::integer as month,
  count(distinct d.work_date) filter (where d.worked)      as worked_days,
  count(distinct d.work_date)                              as submitted_days,
  coalesce(sum(e.mnp_count),    0)::bigint as mnp_total,
  coalesce(sum(e.new_count),    0)::bigint as new_total,
  coalesce(sum(e.up_count),     0)::bigint as up_total,
  coalesce(sum(e.card_count),   0)::bigint as card_total,
  coalesce(sum(e.denki_count),  0)::bigint as denki_total,
  coalesce(sum(e.hikari_count), 0)::bigint as hikari_total,
  count(e.id)                              as entry_count
from public.performance_days d
left join public.performance_entries e on e.performance_day_id = d.id
where d.deleted_at is null
group by 1, 2, 3, 4;

comment on view public.v_performance_monthly_by_member is
  '社員別の月次集計。件数と稼働人日を整数で返すだけで、生産性（割り算）はアプリ側で計算する。';

grant select on public.v_performance_monthly_by_member to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 019_performance_submission_exceptions.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 019. 実績の提出対象を「日単位」で上書きする
--
-- 【なぜ必要になったか】
--   018 の提出設定は「人 × 曜日」までしか決められない。
--   出勤曜日が固定の人はこれで足りるが、シフトが不定の人には効かない。
--   その人たちは休みの日がすべて「未提出」として並び、
--   提出状況の画面が「赤いだけで何も分からない画面」になる。
--
--   実際の運用でも、移植元のシステムでは「稼働なし」の提出が 1 件も無く、
--   休みの日は提出しない運用になっていた（2026-10-06 に先方へ確認）。
--   曜日の設定だけでは、この実態を受け止められない。
--
-- 【何を足すか】
--   管理者が「この人の この日 は対象／対象外」と決められる例外を 1 行で持つ。
--   前もって決める（事前）ことも、あとから直す（事後）こともできる。
--   曜日の設定より強い。例外がある日は、曜日を見ない。
--
-- 【なぜ提出設定の表に持たせないか】
--   提出設定は「人ごとに 1 行」である。日単位の都合をその行に混ぜると、
--   1 行に何日分もの情報が入り、曜日の設定と例外の区別がつかなくなる。
--   別の表にすると、例外は「足された分だけ」存在し、消せば元の設定に戻る。
--
-- 【実績そのものとは別物】
--   ここで「対象外」にしても、実績の記録は 1 件も変わらない。
--   変わるのは提出状況の見え方だけである。
--   対象外にした日に実績が登録されたら、それはそのまま集計に入る。
-- =============================================================================

create table public.performance_submission_exceptions (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  work_date       date not null,

  -- true  … この日は提出対象にする（曜日の設定で外れていても対象にする）
  -- false … この日は提出対象から外す（休み・有給・研修など）
  is_required     boolean not null,

  -- 「有給」「研修」など、あとから判断の根拠を追えるようにする
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  deleted_at      timestamptz
);

comment on table public.performance_submission_exceptions is
  '実績の提出対象を日単位で上書きする例外。曜日の設定より強い。シフトが不定の人のために管理者が事前・事後どちらでも操作できる。';

comment on column public.performance_submission_exceptions.is_required is
  'true = この日は対象にする、false = この日は対象から外す。曜日の設定を上書きする。';

-- 1 人 1 日 1 件。取り消した（論理削除した）ものは数えない。
create unique index performance_submission_exception_unique
  on public.performance_submission_exceptions (organization_id, member_id, work_date)
  where deleted_at is null;

-- 提出状況の画面は「その日の全員分」を引く
create index performance_submission_exception_date_idx
  on public.performance_submission_exceptions (organization_id, work_date)
  where deleted_at is null;

create trigger performance_submission_exceptions_set_updated_at
  before update on public.performance_submission_exceptions
  for each row execute function app.set_updated_at();

alter table public.performance_submission_exceptions enable row level security;
alter table public.performance_submission_exceptions force row level security;

revoke all on public.performance_submission_exceptions from anon, authenticated;
grant select, insert, update on public.performance_submission_exceptions to authenticated;

-- 本人も「自分のこの日は提出しなくてよい」と知る必要があるため、閲覧は全メンバー
create policy performance_submission_exceptions_select
  on public.performance_submission_exceptions
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy performance_submission_exceptions_insert
  on public.performance_submission_exceptions
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_submission_exceptions_update
  on public.performance_submission_exceptions
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 保存（admin 以上）
--
-- 【取り消しも同じ入口にする】
--   target_clear = true なら論理削除して、曜日の設定に戻す。
--   「例外を消す」専用の関数を別に作ると、権限の確認が 2 か所に散る。
-- =============================================================================

create or replace function app.set_submission_exception(
  target_member_id uuid,
  target_work_date date,
  target_is_required boolean,
  target_note text,
  target_clear boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m            public.organization_members%rowtype;
  org          uuid;
  actor_id     uuid;
  actor_role   app.member_role;
  exception_id uuid;
begin
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;

  -- 取り消し: 例外を消して、曜日の設定に戻す
  if target_clear then
    update public.performance_submission_exceptions
       set deleted_at = now(), updated_by = auth.uid()
     where organization_id = org
       and member_id = target_member_id
       and work_date = target_work_date
       and deleted_at is null
    returning id into exception_id;

    if exception_id is null then
      return jsonb_build_object('ok', false, 'reason', 'exception_not_found');
    end if;

    return jsonb_build_object('ok', true, 'cleared', true, 'exception_id', exception_id);
  end if;

  if target_is_required is null then
    return jsonb_build_object('ok', false, 'reason', 'is_required_required');
  end if;

  -- 取り消し済みの行が残っていると部分一意インデックスをすり抜けて
  -- 同じ日の例外が 2 行になる。先に生かし直す。
  update public.performance_submission_exceptions
     set is_required = target_is_required,
         note        = nullif(btrim(coalesce(target_note, '')), ''),
         deleted_at  = null,
         updated_by  = auth.uid()
   where organization_id = org
     and member_id = target_member_id
     and work_date = target_work_date
  returning id into exception_id;

  if exception_id is null then
    insert into public.performance_submission_exceptions
      (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
    values
      (org, target_member_id, target_work_date, target_is_required,
       nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
    returning id into exception_id;
  end if;

  return jsonb_build_object('ok', true, 'cleared', false, 'exception_id', exception_id);
end;
$$;

comment on function app.set_submission_exception is
  '提出対象を日単位で上書きする（admin 以上）。target_clear = true で例外を取り消し、曜日の設定に戻す。';

create or replace function public.set_submission_exception(
  target_member_id uuid, target_work_date date,
  target_is_required boolean, target_note text, target_clear boolean default false
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_exception(target_member_id, target_work_date,
                                      target_is_required, target_note, target_clear);
$$;

revoke execute on function app.set_submission_exception(uuid, date, boolean, text, boolean)
  from public, anon;
revoke execute on function public.set_submission_exception(uuid, date, boolean, text, boolean)
  from public, anon;
grant execute on function app.set_submission_exception(uuid, date, boolean, text, boolean)
  to authenticated;
grant execute on function public.set_submission_exception(uuid, date, boolean, text, boolean)
  to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 020_performance_breakdown_view.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 020. キャリア・クライアント・現場ごとの月次集計
--
-- 【なぜビューを足すか】
--   018 の月次集計は「社員 × 月」までしか返さない。
--   キャリア別の画面は「キャリア × 月」「キャリア × クライアント」
--   「キャリア × 現場」で数字を出す必要がある。
--   明細を全部アプリへ読み出して足し上げることもできるが、
--   6 か月ぶんとなると数千行をブラウザの裏で運ぶことになり、
--   月が変わるたびに重くなる。足し算は DB に任せる。
--
-- 【1 本のビューで足りる】
--   粒度を「月 × キャリア × 現場 × クライアント」まで細かくしておけば、
--   キャリア別・クライアント別・現場別のどれも、このビューを足し上げるだけで出せる。
--   画面ごとにビューを作ると、同じ数字の定義が 3 か所に散る。
--
-- 【割り算はしない】
--   018 と同じく、返すのは整数の件数だけ。生産性（割り算）はアプリ側で 1 回だけ行う。
--   SQL で割ると画面と CSV で丸めがずれる。
--
-- 【稼働人日は返さない】
--   稼働人日は「人 × 日」で数える。1 日に 2 キャリアで稼働した人を
--   キャリアごとに 1 人日と数えると、合計が実際の稼働日数より大きくなる。
--   キャリア別に意味のある分母が決められていないため、件数だけを返す。
--   （分母の定義が決まったら、ここに列を足す）
--
-- 【「稼働なし」の日は入らない】
--   明細が無い日は 1 行も作らない。件数の集計なので、それで足りる。
-- =============================================================================

create view public.v_performance_monthly_breakdown
with (security_invoker = true) as
select
  d.organization_id,
  extract(year  from d.work_date)::integer as year,
  extract(month from d.work_date)::integer as month,
  e.carrier_id,
  e.site_id,
  e.client_id,
  coalesce(sum(e.mnp_count),    0)::bigint as mnp_total,
  coalesce(sum(e.new_count),    0)::bigint as new_total,
  coalesce(sum(e.up_count),     0)::bigint as up_total,
  coalesce(sum(e.card_count),   0)::bigint as card_total,
  coalesce(sum(e.denki_count),  0)::bigint as denki_total,
  coalesce(sum(e.hikari_count), 0)::bigint as hikari_total,
  count(e.id)                              as entry_count,
  -- その組み合わせで稼働した「人 × 日」の数。
  -- キャリアをまたいで足すと重複するため、合計の分母には使わないこと。
  count(distinct (d.member_id, d.work_date)) as member_days
from public.performance_days d
join public.performance_entries e on e.performance_day_id = d.id
where d.deleted_at is null
  and d.worked
group by 1, 2, 3, 4, 5, 6;

comment on view public.v_performance_monthly_breakdown is
  'キャリア × 現場 × クライアントの月次集計。件数を整数で返すだけで、割り算はアプリ側で行う。member_days はキャリアをまたいで足すと重複するため合計の分母には使わない。';

grant select on public.v_performance_monthly_breakdown to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 021_performance_range_totals.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 021. 期間合計を DB 側で計算する
--
-- 【何が無駄だったか】
--   前月比は「1 日〜今日」のような月の途中までの合計を必要とする。
--   018 の月次ビューは月単位なので使えず、アプリ側では
--   「期間内の稼働日を全部読んで、明細も全部読んで、JS で足す」ことをしていた。
--
--   社員 10 人・1 人 20 日・1 日 2 明細の会社なら、1 か月で
--   稼働日 200 行 ＋ 明細 400 行。全体サマリーは当月と前月の 2 回ぶん読むので、
--   画面を 1 回開くたびに 1,200 行を JSON で運んでいた。
--   そこから作る数字は 10 個ほどしかない。
--
-- 【何を足すか】
--   期間を渡すと整数だけを返す関数。運ぶのは 1 行になる。
--   読む行は同じでも、PostgreSQL の中で足して終わるため、
--   ネットワークと JSON の解析が丸ごと消える。
--
-- 【security invoker にする理由】
--   呼んだ人の権限で動くので RLS がそのまま効く。
--   member が他人の実績を含む合計を取れてしまう、という抜け道を作らない。
--
-- 【割り算はしない】
--   018・020 と同じく返すのは整数だけ。生産性はアプリ側で 1 回だけ割る。
-- =============================================================================

create or replace function app.performance_range_totals(
  target_org uuid,
  range_from date,
  range_to date,
  target_member uuid default null
)
returns table (
  worked_days    bigint,
  submitted_days bigint,
  mnp_total      bigint,
  new_total      bigint,
  up_total       bigint,
  card_total     bigint,
  denki_total    bigint,
  hikari_total   bigint,
  entry_count    bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select
    count(distinct d.work_date) filter (where d.worked)       as worked_days,
    count(distinct d.work_date)                               as submitted_days,
    coalesce(sum(e.mnp_count),    0)::bigint                   as mnp_total,
    coalesce(sum(e.new_count),    0)::bigint                   as new_total,
    coalesce(sum(e.up_count),     0)::bigint                   as up_total,
    coalesce(sum(e.card_count),   0)::bigint                   as card_total,
    coalesce(sum(e.denki_count),  0)::bigint                   as denki_total,
    coalesce(sum(e.hikari_count), 0)::bigint                   as hikari_total,
    count(e.id)                                                as entry_count
  from public.performance_days d
  left join public.performance_entries e on e.performance_day_id = d.id
  where d.organization_id = target_org
    and d.deleted_at is null
    and d.work_date between range_from and range_to
    and (target_member is null or d.member_id = target_member);
$$;

comment on function app.performance_range_totals is
  '期間の合計を整数で返す（RLS は呼び出した人の権限で効く）。前月比のように月の途中で区切る集計に使う。割り算はアプリ側で行う。';

create or replace function public.performance_range_totals(
  target_org uuid, range_from date, range_to date, target_member uuid default null
)
returns table (
  worked_days bigint, submitted_days bigint,
  mnp_total bigint, new_total bigint, up_total bigint,
  card_total bigint, denki_total bigint, hikari_total bigint,
  entry_count bigint
)
language sql stable security invoker set search_path = public, pg_temp as $$
  select * from app.performance_range_totals(target_org, range_from, range_to, target_member);
$$;

revoke execute on function app.performance_range_totals(uuid, date, date, uuid) from public, anon;
revoke execute on function public.performance_range_totals(uuid, date, date, uuid) from public, anon;
grant execute on function app.performance_range_totals(uuid, date, date, uuid) to authenticated;
grant execute on function public.performance_range_totals(uuid, date, date, uuid) to authenticated;


-- =============================================================================
-- 【稼働日に日付の索引を足す】
--   期間で絞る問い合わせ（上の関数、カレンダー、日ごとの一覧）は
--   すべて organization_id ＋ work_date で範囲検索する。
--   018 の索引は (organization_id, member_id, work_date) の部分一意索引だけで、
--   member_id を指定しない検索では先頭列が効かない。
-- =============================================================================

create index if not exists performance_days_org_date_idx
  on public.performance_days (organization_id, work_date)
  where deleted_at is null;

comment on index public.performance_days_org_date_idx is
  '期間で絞る集計（前月比・カレンダー・提出状況）のための索引。';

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
