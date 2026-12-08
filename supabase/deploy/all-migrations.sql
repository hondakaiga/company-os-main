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

-- ═══════════════════════════════════════════════════════════════════════
-- 022_invoice_payments.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 022. 発行請求書の入金を記録し、未入金を見えるようにする
--
-- 【今まで何が無かったか】
--   請求書は「送信済み」になったら、そこで終わりだった。
--   入金があったかどうかを置く場所がどこにも無く、
--   「いくら請求して、いくら回収できていないか」が分からない。
--   通帳と請求書の突き合わせは人の記憶と目視に頼ることになる。
--
-- 【なぜ invoices に paid_at を足さないか】
--   ① 送信済みの請求書は app.guard_invoice_update() が守っており、
--      status を含む主要な列を一切変更できない。
--      入金を status の遷移で表すと、この守りを緩めることになる。
--   ② 入金は 1 回とは限らない。手数料を引かれた分だけ後から振り込まれる、
--      月末にまとめて複数件ぶん入る、といったことが実際に起きる。
--      1 行に 1 つの日付しか置けないと、そこで破綻する。
--   ③ 入金の記録はお金の出入りの記録そのものなので、
--      settlements や audit_logs と同じく「足すだけ」にしておきたい。
--
--   そこで、請求書とは別の表に 1 件ずつ足していく形にする。
--
-- 【間違えたときは消さずに「取り消し」にする】
--   入力ミスは必ず起きる。しかし行を物理的に消すと、
--   「いつ誰がいくらと記録し、いつ取り消したか」が追えなくなる。
--   取り消しは voided_at を立てるだけにして、行は残す。
--   集計は取り消し済みを除く。金額や日付そのものは後から変えられない。
--
-- 【割り算も端数処理もしない】
--   入金額は円の整数。請求額との差額（未入金額）は引き算だけで出る。
-- =============================================================================

-- =============================================================================
-- 【何度流しても同じ結果になるように書く】
--   Supabase の SQL エディタは複数の文をまとめて 1 つの取引にしない。
--   途中で止まると「前半だけ入った」状態が残り、同じものをもう一度流すと
--   「すでにある」で止まって先へ進めなくなる。
--   そこで、作る前に有無を確かめる書き方にそろえてある。
-- =============================================================================

-- 入金が別の会社の請求書に付かないようにするための複合外部キーの受け皿。
-- （id だけの外部キーだと、組織をまたいだ行を作られても DB が気づけない）
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'invoices_org_id_key'
       and conrelid = 'public.invoices'::regclass
  ) then
    alter table public.invoices
      add constraint invoices_org_id_key unique (organization_id, id);
  end if;
end;
$$;


create table if not exists public.invoice_payments (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  invoice_id      uuid not null references public.invoices (id) on delete restrict,

  -- 通帳に入った日。請求日や記録した日ではない
  paid_on         date not null,
  -- 円の整数。1 円以上。過入金・返金はこの表では扱わない
  amount          bigint not null,
  -- 「振込」「現金」など。会社ごとに呼び方が違うので自由入力にする
  method          text,
  -- 「振込手数料 440 円が引かれている」など、差額の理由を残す場所
  note            text,

  -- 取り消し（行は消さない）
  voided_at       timestamptz,
  voided_by       uuid references public.organization_members (id),
  void_reason     text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint invoice_payments_amount_positive check (amount > 0),
  constraint invoice_payments_void_has_reason check (
    voided_at is null or void_reason is not null
  ),
  -- 組織をまたいだ請求書には入金を付けられない
  constraint invoice_payments_same_organization
    foreign key (organization_id, invoice_id)
    references public.invoices (organization_id, id)
);

comment on table public.invoice_payments is
  '発行請求書への入金。1 件の請求書に複数回入る（分割入金・手数料差引）ため 1 行 1 入金で足していく。訂正は行を消さず voided_at を立てる。';

comment on column public.invoice_payments.paid_on is
  '通帳に入った日。請求日でも記録した日でもない。未入金の判定はこの日付ではなく請求書の支払期日で行う。';

comment on column public.invoice_payments.voided_at is
  '取り消した日時。立っている行は集計から外すが、行は残して誰がいつ記録し取り消したかを追えるようにする。';

-- 未入金の画面は「請求書ごとの入金合計」を引く
create index if not exists invoice_payments_invoice_idx
  on public.invoice_payments (invoice_id)
  where voided_at is null;

-- 「今月いくら入ったか」を期間で引く
create index if not exists invoice_payments_org_paid_on_idx
  on public.invoice_payments (organization_id, paid_on)
  where voided_at is null;

drop trigger if exists invoice_payments_set_updated_at on public.invoice_payments;
create trigger invoice_payments_set_updated_at
  before update on public.invoice_payments
  for each row execute function app.set_updated_at();


-- =============================================================================
-- 記録した内容は後から書き換えられない
--
--   変えてよいのは「取り消す」ことだけ。金額・日付・請求書を後から直せると、
--   通帳と突き合わせた記録という性質が失われる。
--   直したいときは取り消して、正しい内容でもう 1 件記録する。
-- =============================================================================

create or replace function app.guard_invoice_payment_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.invoice_id      is distinct from old.invoice_id
  or new.organization_id is distinct from old.organization_id
  or new.paid_on         is distinct from old.paid_on
  or new.amount          is distinct from old.amount
  or new.method          is distinct from old.method
  or new.note            is distinct from old.note
  or new.created_at      is distinct from old.created_at
  or new.created_by      is distinct from old.created_by then
    raise exception 'invoice payment % cannot be edited; void it and record a new one instead', old.id
      using errcode = 'restrict_violation';
  end if;

  -- 取り消しは一方通行。戻せると「取り消した記録」が意味を持たなくなる
  if old.voided_at is not null and new.voided_at is null then
    raise exception 'invoice payment % has been voided and cannot be restored', old.id
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists invoice_payments_guard_update on public.invoice_payments;
create trigger invoice_payments_guard_update
  before update on public.invoice_payments
  for each row execute function app.guard_invoice_payment_update();


-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.invoice_payments enable row level security;
alter table public.invoice_payments force row level security;

revoke all on public.invoice_payments from anon, authenticated;
-- 【重要】DELETE は誰にも与えない
grant select, insert, update on public.invoice_payments to authenticated;

-- 閲覧は全メンバー。請求書そのものが全メンバーに見えるため、そろえる
drop policy if exists invoice_payments_select on public.invoice_payments;
create policy invoice_payments_select on public.invoice_payments
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 記録と取り消しは admin 以上（受領請求書の「支払済み」と同じ水準）
drop policy if exists invoice_payments_insert on public.invoice_payments;
create policy invoice_payments_insert on public.invoice_payments
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists invoice_payments_update on public.invoice_payments;
create policy invoice_payments_update on public.invoice_payments
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 請求書ごとの未入金額
--
-- 【送信済みだけを対象にする】
--   下書き・承認待ち・予約済みはまだ相手に届いていない。
--   届いていないものを「未入金」と呼ぶと、回収すべき金額が水増しされる。
--   破棄した請求書も status が 'discarded' になるのでここには出ない。
--
-- 【期日が近いかどうかは返さない】
--   「何日前から注意する」は見せ方の決めごとで、会社や担当者で変わる。
--   DB には事実（支払期日・入金額）だけを置き、画面側で判断する。
--   そうしないと、同じ閾値が SQL と画面の 2 か所に書かれて必ずずれる。
-- =============================================================================

-- 列を足したときに create or replace では置き換えられないため、
-- 依存している合計のビューから順に落として作り直す
drop view if exists public.v_invoice_receivable_dashboard;
drop view if exists public.v_invoice_receivables;

create view public.v_invoice_receivables
with (security_invoker = true) as
select
  i.organization_id,
  i.id                                               as invoice_id,
  i.invoice_number,
  i.partner_id,
  -- 請求した時点の宛名。取引先マスタを直しても過去の請求書は変わらない
  coalesce(i.bill_to_snapshot ->> 'name', '')        as partner_name,
  i.subject,
  i.issue_date,
  i.due_date,
  i.sent_at,
  i.total,
  coalesce(p.paid_total, 0)::bigint                  as paid_total,
  (i.total - coalesce(p.paid_total, 0))::bigint      as outstanding,
  p.last_paid_on,
  coalesce(p.payment_count, 0)::bigint               as payment_count
from public.invoices i
left join lateral (
  select
    sum(ip.amount)::bigint as paid_total,
    max(ip.paid_on)        as last_paid_on,
    count(*)               as payment_count
  from public.invoice_payments ip
  where ip.invoice_id = i.id
    and ip.voided_at is null
) p on true
where i.status = 'sent';

comment on view public.v_invoice_receivables is
  '送信済み請求書ごとの請求額・入金済み額・未入金額。取り消した入金は含めない。期日が近いかどうかの判定は画面側で行う。';

grant select on public.v_invoice_receivables to authenticated;


-- =============================================================================
-- 会社全体の未入金（1 行）
--
-- 【なぜ合計をビューにするか】
--   ホーム画面のように「数字だけ欲しい」場所で、未入金の請求書を全件
--   読み出して足すと、年を越えたあたりから重くなる。足し算は DB に任せる。
--
-- 【期日超過だけは DB で判定する】
--   「期日を過ぎている」は閾値ではなく事実（支払期日 < 今日）なので、
--   見せ方の決めごとではない。JST の今日で比べる。
-- =============================================================================

create view public.v_invoice_receivable_dashboard
with (security_invoker = true) as
select
  r.organization_id,
  coalesce(sum(r.outstanding) filter (where r.outstanding > 0), 0)::bigint   as outstanding_total,
  count(*) filter (where r.outstanding > 0)                                  as outstanding_count,
  coalesce(sum(r.outstanding) filter (
    where r.outstanding > 0 and r.due_date < app.today_jst()
  ), 0)::bigint                                                              as overdue_total,
  count(*) filter (where r.outstanding > 0 and r.due_date < app.today_jst()) as overdue_count,
  coalesce(sum(r.total), 0)::bigint                                          as billed_total,
  coalesce(sum(r.paid_total), 0)::bigint                                     as paid_total,
  min(r.due_date) filter (where r.outstanding > 0)                           as oldest_due_date
from public.v_invoice_receivables r
group by r.organization_id;

comment on view public.v_invoice_receivable_dashboard is
  '会社全体の未入金の合計（送信済み請求書のみ）。期日超過は JST の今日で判定する。';

grant select on public.v_invoice_receivable_dashboard to authenticated;


-- =============================================================================
-- 入金を記録する（admin 以上）
--
-- 【請求額を超える入金は受け付けない】
--   桁を 1 つ多く打つ、同じ入金を 2 回記録する、といった取り違えは必ず起きる。
--   止めずに受け入れると未入金額がマイナスになり、合計が狂う。
--   残額を添えて断り、画面で「残りいくらか」が分かるようにする。
--
-- 【未来の日付は受け付けない】
--   通帳に入った日を記録するものなので、まだ来ていない日は入りえない。
--   入金予定を置きたくなったら、それは別の仕組みにする。
-- =============================================================================

create or replace function app.record_invoice_payment(
  target_invoice uuid,
  target_paid_on date,
  target_amount  bigint,
  target_method  text default null,
  target_note    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv         public.invoices%rowtype;
  actor_id    uuid;
  actor_role  app.member_role;
  paid_total  bigint;
  remaining   bigint;
  payment_id  uuid;
begin
  select * into inv from public.invoices where id = target_invoice;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_sent',
                              'current_status', inv.status::text);
  end if;

  if target_paid_on is null then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_required');
  end if;
  if target_paid_on > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_in_future');
  end if;

  if target_amount is null or target_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  end if;

  select coalesce(sum(amount), 0)::bigint into paid_total
    from public.invoice_payments
   where invoice_id = inv.id and voided_at is null;

  remaining := inv.total - paid_total;
  if target_amount > remaining then
    return jsonb_build_object('ok', false, 'reason', 'amount_exceeds_outstanding',
                              'remaining', remaining);
  end if;

  insert into public.invoice_payments
    (organization_id, invoice_id, paid_on, amount, method, note, created_by, updated_by)
  values
    (inv.organization_id, inv.id, target_paid_on, target_amount,
     nullif(btrim(coalesce(target_method, '')), ''),
     nullif(btrim(coalesce(target_note, '')), ''),
     auth.uid(), auth.uid())
  returning id into payment_id;

  return jsonb_build_object(
    'ok', true,
    'payment_id', payment_id,
    'remaining', remaining - target_amount
  );
end;
$$;

comment on function app.record_invoice_payment is
  '送信済み請求書への入金を 1 件記録する（admin 以上）。残額を超える入金と未来日付は受け付けない。';


-- =============================================================================
-- 入金を取り消す（admin 以上）
--
--   行は消さない。理由を必ず書かせる。
-- =============================================================================

create or replace function app.void_invoice_payment(
  target_payment uuid,
  target_reason  text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  pay        public.invoice_payments%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  reason     text;
begin
  select * into pay from public.invoice_payments where id = target_payment;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(pay.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if pay.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'payment_already_voided');
  end if;

  reason := nullif(btrim(coalesce(target_reason, '')), '');
  if reason is null then
    return jsonb_build_object('ok', false, 'reason', 'void_reason_required');
  end if;

  update public.invoice_payments
     set voided_at   = now(),
         voided_by   = actor_id,
         void_reason = reason,
         updated_by  = auth.uid()
   where id = pay.id;

  return jsonb_build_object('ok', true, 'payment_id', pay.id);
end;
$$;

comment on function app.void_invoice_payment is
  '入金の記録を取り消す（admin 以上）。行は消さず voided_at を立てる。理由は必須。';


-- -----------------------------------------------------------------------------
-- public の入口（PostgREST から呼べるのはこちら）
-- -----------------------------------------------------------------------------

create or replace function public.record_invoice_payment(
  target_invoice uuid, target_paid_on date, target_amount bigint,
  target_method text default null, target_note text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.record_invoice_payment(target_invoice, target_paid_on, target_amount,
                                    target_method, target_note);
$$;

create or replace function public.void_invoice_payment(
  target_payment uuid, target_reason text
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.void_invoice_payment(target_payment, target_reason);
$$;

revoke execute on function app.record_invoice_payment(uuid, date, bigint, text, text)
  from public, anon;
revoke execute on function public.record_invoice_payment(uuid, date, bigint, text, text)
  from public, anon;
grant execute on function app.record_invoice_payment(uuid, date, bigint, text, text)
  to authenticated;
grant execute on function public.record_invoice_payment(uuid, date, bigint, text, text)
  to authenticated;

revoke execute on function app.void_invoice_payment(uuid, text) from public, anon;
revoke execute on function public.void_invoice_payment(uuid, text) from public, anon;
grant execute on function app.void_invoice_payment(uuid, text) to authenticated;
grant execute on function public.void_invoice_payment(uuid, text) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 023_performance_schedule.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 023. 出勤予定をまとめて入れられるようにする
--
-- 【なぜ必要になったか】
--   018 の提出設定は「人 × 曜日」で提出対象を決める。
--   019 で「人 × 日」の例外を足したが、これは曜日で決まる人の
--   ときどきの休みを拾うためのものだった。
--
--   先方に確認したところ（2026-10-07）、
--   **全員が固定曜日ではなく**、数日続けて出勤して 1〜2 日休む形で、
--   その並びは週ごとに変わる、という回答だった。
--   つまり曜日ではひとりも決められない。
--
--   このまま 019 の例外だけで運用すると、管理者が毎日 1 件ずつ
--   「この人のこの日は対象外」を押し続けることになる。
--   先方からも「手間が大きい。出勤日の予定をまとめて入力できる仕組みを」
--   という要望が出ている。
--
-- 【何を足すか】
--   ① 提出の決め方を「曜日」と「出勤予定（シフト制）」から選べるようにする
--   ② 1 か月分の出勤予定を 1 回の呼び出しで置き換える関数
--   ③ 自分の予定は本人も入れられるようにする
--
-- 【なぜ本人にも開けるか】
--   シフトを一番よく知っているのは本人である。
--   管理者だけが入力できると、人数が増えたぶんだけ管理者の作業が増え、
--   いずれ入力されなくなる。入力されなければ提出状況は意味を失う。
--   他人の予定を触れるのは従来どおり管理者だけにする。
--
-- 【入れていない日は「対象外」】
--   予定が入っていない日を未提出として赤くすると、
--   運用を始めた月は画面が真っ赤になって誰も見なくなる。
--   予定が無い日は休みとみなす。
--   （そのかわり「今月の予定を 1 日も入れていない人」を画面に出して促す）
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 決め方の選択（曜日 / 出勤予定）
-- -----------------------------------------------------------------------------

alter table public.performance_submission_settings
  add column if not exists uses_schedule boolean not null default false;

comment on column public.performance_submission_settings.uses_schedule is
  'true = 出勤予定（シフト制）で決める。曜日は見ない。false = 曜日で決める（018 の既定）。';

-- 「出勤予定で決める人」の今月の予定を引くときに使う
create index if not exists performance_submission_uses_schedule_idx
  on public.performance_submission_settings (organization_id)
  where uses_schedule;


-- -----------------------------------------------------------------------------
-- 2. 自分の予定は本人も入れられるようにする（RLS）
--
--   019 では insert / update とも admin 限定だった。
--   自分の行に限り member 以上でも触れるようにする。
--   他人の行は従来どおり admin だけ。
-- -----------------------------------------------------------------------------

drop policy if exists performance_submission_exceptions_insert
  on public.performance_submission_exceptions;
create policy performance_submission_exceptions_insert
  on public.performance_submission_exceptions
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    or (
      (select app.has_role(organization_id, 'member'))
      and member_id = (select app.current_member_id(organization_id))
    )
  );

drop policy if exists performance_submission_exceptions_update
  on public.performance_submission_exceptions;
create policy performance_submission_exceptions_update
  on public.performance_submission_exceptions
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  )
  with check ((select app.is_member(organization_id)));


-- -----------------------------------------------------------------------------
-- 3. 提出設定に「決め方」を足す
--
--   引数が増えるため、古い 4 引数の関数は落としてから作り直す。
--   残したまま既定値つきで足すと、4 引数で呼んだときにどちらを呼ぶか
--   決まらず PostgreSQL がエラーにする。
-- -----------------------------------------------------------------------------

drop function if exists public.set_submission_setting(uuid, boolean, text[], text);
drop function if exists app.set_submission_setting(uuid, boolean, text[], text);

create or replace function app.set_submission_setting(
  target_member_id    uuid,
  target_is_required  boolean,
  target_weekdays     text[],
  target_note         text,
  target_uses_schedule boolean default false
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

  -- 出勤予定で決める人は曜日を見ないが、表の制約（曜日が 1 つ以上）があるため
  -- 既定の毎日を入れておく。画面でも「曜日は使わない」と出す。
  if target_uses_schedule and array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  -- 対象にするなら曜日が 1 つ以上必要。外すなら is_required を false にする。
  if target_is_required and array_length(clean_days, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'weekdays_required');
  end if;
  if array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  insert into public.performance_submission_settings
    (organization_id, member_id, is_required, weekdays, uses_schedule, note, created_by, updated_by)
  values
    (org, target_member_id, coalesce(target_is_required, true), clean_days,
     coalesce(target_uses_schedule, false),
     nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
  on conflict (organization_id, member_id) do update
    set is_required   = excluded.is_required,
        weekdays      = excluded.weekdays,
        uses_schedule = excluded.uses_schedule,
        note          = excluded.note,
        updated_by    = auth.uid()
  returning id into setting_id;

  return jsonb_build_object('ok', true, 'setting_id', setting_id);
end;
$$;

comment on function app.set_submission_setting is
  '実績の提出設定を保存する（admin 以上）。uses_schedule = true なら曜日ではなく出勤予定で決める。';

create or replace function public.set_submission_setting(
  target_member_id uuid, target_is_required boolean,
  target_weekdays text[], target_note text,
  target_uses_schedule boolean default false
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_setting(target_member_id, target_is_required,
                                    target_weekdays, target_note, target_uses_schedule);
$$;

revoke execute on function app.set_submission_setting(uuid, boolean, text[], text, boolean)
  from public, anon;
revoke execute on function public.set_submission_setting(uuid, boolean, text[], text, boolean)
  from public, anon;
grant execute on function app.set_submission_setting(uuid, boolean, text[], text, boolean)
  to authenticated;
grant execute on function public.set_submission_setting(uuid, boolean, text[], text, boolean)
  to authenticated;


-- -----------------------------------------------------------------------------
-- 4. 1 日単位の設定を、自分の分なら本人も変えられるようにする
--
--   019 の関数は admin 限定だった。自分の分だけ member 以上に開く。
-- -----------------------------------------------------------------------------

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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 他人の予定を触れるのは管理者だけ
  if actor_id <> target_member_id
     and app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;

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
  '提出対象を日単位で決める。自分の分は member 以上、他人の分は admin 以上。target_clear = true で取り消す。';


-- -----------------------------------------------------------------------------
-- 5. 1 か月分の出勤予定をまとめて置き換える
--
-- 【なぜ「置き換え」にするか】
--   画面は 1 か月のカレンダーで、押した日の集まりがそのまま予定になる。
--   「足す」だけにすると、間違えて押した日を消す手段が別に要る。
--   送られてきた日の集まりを、その月の予定そのものとして扱う。
--
-- 【曜日で決める人にも使える】
--   曜日の設定で対象になる日を外したいときは、その日に「対象外」の行を残す。
--   こうしておくと、どちらの決め方の人でも
--   「保存したあとの対象日 = 画面で選んだ日」が必ず成り立つ。
--
-- 【1 回の呼び出しで終わらせる】
--   31 日ぶんを 1 日ずつ呼ぶと、画面を 1 回保存するのに 31 往復になる。
--   月をまたいだ日付は無視する（画面の送信内容を信用しない）。
-- -----------------------------------------------------------------------------

create or replace function app.set_submission_schedule(
  target_member_id uuid,
  target_year      integer,
  target_month     integer,
  target_dates     date[],
  target_note      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m             public.organization_members%rowtype;
  org           uuid;
  actor_id      uuid;
  actor_role    app.member_role;
  month_start   date;
  month_end     date;
  setting       public.performance_submission_settings%rowtype;
  weekday_names text[] := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  chosen        date[];
  day_          date;
  wants         boolean;
  weekday_due   boolean;
  clean_note    text;
  required_days integer := 0;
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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if actor_id <> target_member_id
     and app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  month_start := make_date(target_year, target_month, 1);
  month_end   := (month_start + interval '1 month' - interval '1 day')::date;

  -- その月の日付だけを残し、重複を除く
  select coalesce(array_agg(distinct d), '{}'::date[]) into chosen
    from unnest(coalesce(target_dates, '{}'::date[])) as d
   where d between month_start and month_end;

  select * into setting from public.performance_submission_settings
   where organization_id = org and member_id = target_member_id;

  clean_note := nullif(btrim(coalesce(target_note, '')), '');

  for day_ in select generate_series(month_start, month_end, interval '1 day')::date loop
    wants := day_ = any (chosen);

    -- 曜日の設定でもともと対象になる日か
    weekday_due := setting.id is not null
                   and setting.is_required
                   and not coalesce(setting.uses_schedule, false)
                   and weekday_names[extract(isodow from day_)::integer] = any (setting.weekdays);

    if wants then
      required_days := required_days + 1;

      update public.performance_submission_exceptions
         set is_required = true,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, true, clean_note, auth.uid(), auth.uid());
      end if;

    elsif weekday_due then
      -- 曜日では対象になる日だが、予定から外れた。明示的に「対象外」を残す
      update public.performance_submission_exceptions
         set is_required = false,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, false, clean_note, auth.uid(), auth.uid());
      end if;

    else
      -- もともと対象でない日。行を残す意味がないので取り消す
      update public.performance_submission_exceptions
         set deleted_at = now(), updated_by = auth.uid()
       where organization_id = org and member_id = target_member_id
         and work_date = day_ and deleted_at is null;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', target_year,
    'month', target_month,
    'required_days', required_days
  );
end;
$$;

comment on function app.set_submission_schedule is
  '1 か月分の出勤予定を置き換える。自分の分は member 以上、他人の分は admin 以上。保存後の対象日は渡した日付そのものになる。';

create or replace function public.set_submission_schedule(
  target_member_id uuid, target_year integer, target_month integer,
  target_dates date[], target_note text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_schedule(target_member_id, target_year, target_month,
                                     target_dates, target_note);
$$;

revoke execute on function app.set_submission_schedule(uuid, integer, integer, date[], text)
  from public, anon;
revoke execute on function public.set_submission_schedule(uuid, integer, integer, date[], text)
  from public, anon;
grant execute on function app.set_submission_schedule(uuid, integer, integer, date[], text)
  to authenticated;
grant execute on function public.set_submission_schedule(uuid, integer, integer, date[], text)
  to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 024_transport_expenses.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 024. 交通費を「出勤日ごとに 1 行」で入れられるようにする
--
-- 【なぜ経費の中に入れるか】
--   交通費は立替えて後で返してもらうお金で、承認も精算も既存の経費と同じ流れになる。
--   別の表にすると、精算（app.execute_settlement）・未精算額のビュー・月次集計を
--   すべて二重に書くことになり、合計が合わない画面が必ず出る。
--   経費の行に「交通費として入れた」印と、交通費だけに要る欄を足す。
--
-- 【なぜ列を足すだけで済むか】
--   承認から精算までの流れは status と payment_method だけを見ている。
--   行の形が変わっても、その流れには一切触らずに済む。
--
-- 【領収書なしを「要確認」にしない】
--   電車賃は領収書が出ないのが普通で、3 万円未満の公共交通機関は
--   帳簿の記載だけで仕入税額控除が認められる（公共交通機関特例）。
--   交通費の行まで「領収書なし」で要確認にすると、
--   毎日の行がすべて要確認になり、本当に確認が要る経費が埋もれる。
--   そのかわり、金額が大きいときは入力画面で注意を出す（domain/transport.ts）。
--
-- 【金額は手入力】
--   実費をその都度入れる運用である（先方確認 2026-10-07）。
--   現場ごとの定額を持つ案もあったが、まず実費から始める。
--   往復かどうかは金額には効かせず、根拠として残すだけにする。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 経費の行に交通費の欄を足す
-- -----------------------------------------------------------------------------

alter table public.expenses
  add column if not exists is_transport          boolean not null default false,
  -- 現場マスタ（実績管理が有効な会社だけ）。無効な会社では null のまま使う
  add column if not exists transport_site_id     uuid references public.performance_sites (id),
  -- 行き先。現場マスタを選んだときも名前を焼き付ける（マスタ名を直しても過去は変わらない）
  add column if not exists transport_destination text,
  -- 区間。「新宿〜町田」のように、金額の根拠になる
  add column if not exists transport_route       text,
  add column if not exists transport_round_trip  boolean;

comment on column public.expenses.is_transport is
  '交通費の形で入力された行。領収書が無くても要確認にしない（公共交通機関特例）。';
comment on column public.expenses.transport_destination is
  '行き先。現場マスタを選んだ場合もその時点の名前を焼き付ける。マスタの改名で過去の根拠が変わらないようにするため。';
comment on column public.expenses.transport_route is
  '区間（例: 新宿〜町田）。金額の根拠として残す。';
comment on column public.expenses.transport_round_trip is
  '往復なら true。金額には効かせない（金額は実費の手入力）。';

-- 交通費でない行に交通費の欄が入らないようにする
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'expenses_transport_fields_only_for_transport'
       and conrelid = 'public.expenses'::regclass
  ) then
    alter table public.expenses
      add constraint expenses_transport_fields_only_for_transport check (
        is_transport
        or (transport_site_id is null
            and transport_destination is null
            and transport_route is null
            and transport_round_trip is null)
      );
  end if;
end;
$$;

-- 「この人のこの月の交通費」を引く。入れ忘れの検出にも使う
create index if not exists expenses_transport_idx
  on public.expenses (organization_id, payer_member_id, used_on)
  where is_transport and deleted_at is null;


-- -----------------------------------------------------------------------------
-- 2. 精算済みの行は交通費の欄も変えられない
--
--   金額の根拠そのものなので、精算が終わったあとに書き換えられては困る。
-- -----------------------------------------------------------------------------

create or replace function app.guard_expense_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'settled' and new.status = 'settled' then
    if new.amount                is distinct from old.amount
    or new.category_id           is distinct from old.category_id
    or new.payment_method        is distinct from old.payment_method
    or new.payer_member_id       is distinct from old.payer_member_id
    or new.used_on               is distinct from old.used_on
    or new.settlement_id         is distinct from old.settlement_id
    or new.is_transport          is distinct from old.is_transport
    or new.transport_site_id     is distinct from old.transport_site_id
    or new.transport_destination is distinct from old.transport_destination
    or new.transport_route       is distinct from old.transport_route
    or new.transport_round_trip  is distinct from old.transport_round_trip then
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


-- -----------------------------------------------------------------------------
-- 3. 交通費の行は「領収書なし」で要確認にしない
--
--   列を足すので create or replace では置き換えられない。落として作り直す。
-- -----------------------------------------------------------------------------

drop view if exists public.v_expense_settlement_status;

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
    e.is_transport,
    -- 精算対象かどうか（個人立替のみ）
    (e.payment_method = 'personal_advance')                          as is_settleable,
    -- 承認待ち
    (e.status = 'submitted')                                          as is_awaiting_approval,
    -- 承認済みだが未返金。本モジュールの中心指標（要件 5-1）。
    (e.payment_method = 'personal_advance'
      and e.status in ('approved', 'awaiting_settlement'))            as is_unsettled,
    -- 要確認フラグ（要件 5-7）
    (e.tax_rate_type = 'unknown')                                     as needs_review_tax_rate,
    -- 交通費は領収書が出ないのが普通なので、ここでは要確認にしない（024）
    (not e.has_receipt and not e.is_transport)                        as needs_review_receipt,
    ec.is_unknown                                                     as needs_review_category
  from public.expenses e
  join public.expense_categories ec on ec.id = e.category_id
  where e.deleted_at is null;

comment on view public.v_expense_settlement_status is
  '経費 1 件ごとの精算状況と要確認フラグ。交通費は領収書が無くても要確認にしない（公共交通機関特例）。';

grant select on public.v_expense_settlement_status to authenticated;


-- =============================================================================
-- 4. 1 か月ぶんの交通費をまとめて保存する
--
-- 【なぜまとめて送るか】
--   出勤日ごとに 1 行なので、1 か月で 20 行前後になる。
--   1 行ずつ保存すると、画面を 1 回押すのに 20 往復する。
--
-- 【日付ごとに 1 行】
--   同じ人の同じ日の交通費は 1 行にそろえる。
--   2 現場を回った日は、区間に両方を書いて実費の合計を入れる運用にする。
--   行を増やせるようにすると、重複して入れた行に誰も気づけない。
--
-- 【触れるのは下書きと差戻しだけ】
--   申請済み・承認済み・精算済みの行は、この画面からは変えない。
--   承認した金額が後から黙って変わると、承認そのものが意味を失う。
--   変えたい場合は、経費の画面で差し戻してもらう。
--
-- 【金額を空にすると取り消す】
--   打ち間違えた日を消す手段が要る。下書きの行だけ論理削除する。
-- =============================================================================

create or replace function app.save_transport_expenses(
  target_member_id uuid,
  target_rows      jsonb,
  target_submit    boolean default false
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
  is_admin     boolean;
  category     public.expense_categories%rowtype;
  category_code text;
  row_         jsonb;
  used_on_     date;
  amount_      bigint;
  site_id_     uuid;
  site         public.performance_sites%rowtype;
  destination_ text;
  route_       text;
  round_trip_  boolean;
  existing     public.expenses%rowtype;
  new_status   app.expense_status;
  saved        integer := 0;
  cleared      integer := 0;
  skipped      integer := 0;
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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');

  -- 他人の立替を入れられるのは管理者だけ
  if actor_id <> target_member_id and not is_admin then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- 交通費に使う勘定科目は会社設定で決める（会社ごとに科目の作りが違うため）
  select coalesce(value #>> '{}', 'travel') into category_code
    from public.organization_settings
   where organization_id = org and key = 'transport_category_code';
  category_code := coalesce(category_code, 'travel');

  select * into category from public.expense_categories
   where organization_id = org and code = category_code and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'transport_category_missing',
                              'code', category_code);
  end if;

  new_status := case when target_submit then 'submitted' else 'draft' end;

  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    used_on_ := (row_ ->> 'used_on')::date;
    if used_on_ is null then
      return jsonb_build_object('ok', false, 'reason', 'date_required');
    end if;

    amount_      := coalesce((row_ ->> 'amount')::bigint, 0);
    site_id_     := nullif(row_ ->> 'site_id', '')::uuid;
    route_       := nullif(btrim(coalesce(row_ ->> 'route', '')), '');
    destination_ := nullif(btrim(coalesce(row_ ->> 'destination', '')), '');
    round_trip_  := coalesce((row_ ->> 'round_trip')::boolean, false);

    -- 現場を選んだときは、その時点の名前を焼き付ける。
    -- マスタを改名しても、過去の交通費の根拠は変わらないようにするため。
    if site_id_ is not null then
      select * into site from public.performance_sites
       where id = site_id_ and organization_id = org and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'site_not_found');
      end if;
      destination_ := coalesce(destination_, site.name);
    end if;

    select * into existing from public.expenses
     where organization_id = org
       and payer_member_id = target_member_id
       and used_on = used_on_
       and is_transport
       and deleted_at is null
     order by created_at
     limit 1
     for update;

    if found then
      -- 申請より先に進んだ行には触れない
      if existing.status not in ('draft', 'returned') then
        skipped := skipped + 1;
        continue;
      end if;

      if amount_ <= 0 then
        update public.expenses
           set deleted_at = now(), updated_by = auth.uid()
         where id = existing.id;
        cleared := cleared + 1;
        continue;
      end if;

      update public.expenses
         set amount                = amount_,
             category_id           = category.id,
             transport_site_id     = site_id_,
             transport_destination = destination_,
             transport_route       = route_,
             transport_round_trip  = round_trip_,
             description           = coalesce(destination_, route_, '交通費'),
             status                = new_status,
             submitted_at          = case when target_submit then now() else existing.submitted_at end,
             updated_by            = auth.uid()
       where id = existing.id;
      saved := saved + 1;
      continue;
    end if;

    -- 金額が無い日は、そもそも作らない
    if amount_ <= 0 then
      continue;
    end if;

    insert into public.expenses (
      organization_id, payer_member_id, used_on, category_id, amount,
      tax_rate_type, payment_method, description,
      has_receipt, is_transport,
      transport_site_id, transport_destination, transport_route, transport_round_trip,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_,
      new_status, case when target_submit then now() else null end,
      auth.uid(), auth.uid()
    );
    saved := saved + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'saved', saved,
    'cleared', cleared,
    'skipped', skipped,
    'submitted', target_submit
  );
end;
$$;

comment on function app.save_transport_expenses is
  '1 か月ぶんの交通費をまとめて保存する。自分の分は member 以上、他人の分は admin 以上。日付ごとに 1 行。下書きと差戻しの行だけを書き換え、金額を空にすると取り消す。';

create or replace function public.save_transport_expenses(
  target_member_id uuid, target_rows jsonb, target_submit boolean default false
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_transport_expenses(target_member_id, target_rows, target_submit);
$$;

revoke execute on function app.save_transport_expenses(uuid, jsonb, boolean) from public, anon;
revoke execute on function public.save_transport_expenses(uuid, jsonb, boolean) from public, anon;
grant execute on function app.save_transport_expenses(uuid, jsonb, boolean) to authenticated;
grant execute on function public.save_transport_expenses(uuid, jsonb, boolean) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 025_payslips.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 025. 給与明細 / 支払明細書
--
-- 【請求書と別の表にする理由】
--   「請求書の中に」という依頼だが、請求書の表はそのままでは使えない。
--   請求書は partner_id が必須で、宛名を凍結し、インボイス制度の必須項目を
--   検査し、承認と送信の状態機械がその前提で組まれている。
--   相手が取引先ではなくメンバーで、必須項目も税の扱いも違うものを
--   同じ表に押し込むと、両方の検査が互いの邪魔をする。
--
--   使い回すのは土台だけにする。
--     ・採番（invoice_counters は doc_type を持つ設計になっている）
--     ・会社情報の読み込みと PDF の日本語フォント
--     ・ファイルの保存とメール送付の仕組み
--
-- 【雇用と業務委託を 1 つの形で扱う】
--   先方には雇用（給与明細）と業務委託（支払明細書）の両方がいる。
--   どちらも「支給の行」と「控除の行」を並べ、差引支給額を出す形は同じ。
--   業務委託の源泉徴収税は控除の行、雇用の社会保険料も控除の行である。
--   違うのは表題と言葉づかいだけなので、kind で切り替える。
--
-- 【金額は明細から計算する】
--   行の金額は手入力だが、合計を人が入力する経路は作らない。
--   請求書と同じく、合計は DB が行から計算する。
--   合計だけ直せると、行と合わない明細が作れてしまう。
--
-- 【送ったものは変えられない】
--   給与の誤送信は影響が大きい。送信済みの明細は内容を変更できず、
--   直すときは破棄して新しい番号で作り直す（請求書と同じ考え方）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 種類と状態
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'payslip_kind') then
    create type app.payslip_kind as enum ('salary', 'contract');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'payslip_status') then
    create type app.payslip_status as enum (
      'draft',            -- 下書き
      'pending_approval', -- 送信待ち（承認前）
      'approved',         -- 承認済み・未送信
      'sending',          -- 送信中
      'sent',             -- 送信済み
      'discarded'         -- 破棄
    );
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'payslip_section') then
    create type app.payslip_section as enum ('earning', 'deduction');
  end if;
end;
$$;

comment on type app.payslip_kind is
  'salary = 雇用（給与明細）、contract = 業務委託（支払明細書）。表題と言葉づかいだけが変わる。';


-- -----------------------------------------------------------------------------
-- 2. 明細の本体
-- -----------------------------------------------------------------------------

create table if not exists public.payslips (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  kind            app.payslip_kind not null,

  -- 対象の月。1 人 1 月 1 枚にそろえる
  year            integer not null,
  month           integer not null,
  pay_date        date,

  slip_number     text not null,
  sequence_number integer not null,
  issue_year      integer not null,

  -- 渡した時点の宛名を凍結する。表示名を後で変えても明細は変わらない
  recipient_snapshot jsonb not null,

  -- 金額はすべて明細の行から計算した結果。人が入力する経路を作らない
  gross_total     bigint not null default 0,
  deduction_total bigint not null default 0,
  net_total       bigint not null default 0,

  status          app.payslip_status not null default 'draft',
  note            text,

  recipients      text[] not null default '{}',
  pdf_file_id     uuid references public.files (id),

  approved_by     uuid references public.organization_members (id),
  approved_at     timestamptz,
  sent_at         timestamptz,
  sent_by         uuid references public.organization_members (id),
  send_error      text,
  send_attempts   integer not null default 0,
  last_send_attempt_at timestamptz,

  discarded_at    timestamptz,
  discard_reason  text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  unique (organization_id, slip_number),
  unique (organization_id, issue_year, sequence_number),

  constraint payslips_month_valid check (month between 1 and 12),
  constraint payslips_year_valid  check (year between 2000 and 2999),
  -- 送信済みなら送信日時を持つ
  constraint payslips_sent_has_timestamp check (status <> 'sent' or sent_at is not null),
  -- 承認済み以降は必ず承認者を持つ
  constraint payslips_approved_has_approver check (
    status not in ('approved', 'sending', 'sent') or approved_by is not null
  )
);

comment on table public.payslips is
  '給与明細（雇用）／支払明細書（業務委託）。金額は明細の行から計算する。送信済みは変更できず、直すときは破棄して作り直す。';

comment on column public.payslips.recipient_snapshot is
  '渡した時点の宛名（氏名・社員番号・メール）。メンバーの表示名を後で変えても、発行済みの明細は変わらない。';

-- 1 人 1 月 1 枚。破棄したものは数えない
create unique index if not exists payslips_member_month_unique
  on public.payslips (organization_id, member_id, year, month)
  where status <> 'discarded';

create index if not exists payslips_member_idx
  on public.payslips (organization_id, member_id, year, month);

create index if not exists payslips_status_idx
  on public.payslips (organization_id, status);

drop trigger if exists payslips_set_updated_at on public.payslips;
create trigger payslips_set_updated_at
  before update on public.payslips
  for each row execute function app.set_updated_at();


-- -----------------------------------------------------------------------------
-- 3. 明細の行
-- -----------------------------------------------------------------------------

create table if not exists public.payslip_items (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  payslip_id      uuid not null references public.payslips (id) on delete restrict,

  line_no         integer not null,
  -- earning = 支給、deduction = 控除
  section         app.payslip_section not null,
  name            text not null,
  -- 円の整数。控除も正の数で持ち、差し引くのは合計の計算で行う
  amount          bigint not null,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  unique (payslip_id, section, line_no),
  constraint payslip_items_name_present check (btrim(name) <> ''),
  constraint payslip_items_amount_nonnegative check (amount >= 0)
);

comment on table public.payslip_items is
  '明細の行。控除も正の数で持ち、差し引きは合計の計算で行う（マイナスの入力を許すと、支給と控除の区別が崩れる）。';

drop trigger if exists payslip_items_set_updated_at on public.payslip_items;
create trigger payslip_items_set_updated_at
  before update on public.payslip_items
  for each row execute function app.set_updated_at();


-- -----------------------------------------------------------------------------
-- 4. 送信済みは変更できない
-- -----------------------------------------------------------------------------

create or replace function app.guard_payslip_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- 送信済みから動かせるのは「破棄」だけ。
  -- 誤った明細を直す唯一の方法が破棄 → 作り直しなので、ここだけ通す。
  if old.status = 'sent' and new.status <> 'discarded' then
    if new.member_id          is distinct from old.member_id
    or new.kind               is distinct from old.kind
    or new.year               is distinct from old.year
    or new.month              is distinct from old.month
    or new.pay_date           is distinct from old.pay_date
    or new.slip_number        is distinct from old.slip_number
    or new.recipient_snapshot is distinct from old.recipient_snapshot
    or new.gross_total        is distinct from old.gross_total
    or new.deduction_total    is distinct from old.deduction_total
    or new.net_total          is distinct from old.net_total
    or new.pdf_file_id        is distinct from old.pdf_file_id
    or new.status             is distinct from old.status then
      raise exception
        'payslip % has been sent and cannot be modified; discard it and issue a new one instead',
        old.slip_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 破棄したものを戻すと、番号を使い回したのと同じことになる
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'payslip % has been discarded and cannot be reactivated', old.slip_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists payslips_guard_update on public.payslips;
create trigger payslips_guard_update
  before update on public.payslips
  for each row execute function app.guard_payslip_update();

-- 送信済み・送信中・破棄の明細の行は動かせない
create or replace function app.guard_payslip_item_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_status app.payslip_status;
  target_payslip uuid;
begin
  target_payslip := coalesce(new.payslip_id, old.payslip_id);
  select status into current_status from public.payslips where id = target_payslip;

  if current_status in ('sent', 'sending', 'discarded') then
    raise exception 'payslip items cannot be changed once the payslip is %', current_status
      using errcode = 'restrict_violation';
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists payslip_items_guard on public.payslip_items;
create trigger payslip_items_guard
  before insert or update or delete on public.payslip_items
  for each row execute function app.guard_payslip_item_mutation();


-- -----------------------------------------------------------------------------
-- 5. RLS
--
-- 【ここだけ can_view_all を使わない】
--   can_view_all は viewer / admin / owner を通す。
--   しかし給与は個人の収入そのもので、閲覧専用の人に全員分を見せる理由がない。
--   本人は自分の分、admin 以上は全員分、という線にする。
--   roles.ts の「読み取り専用の capability を足さない」という方針からは外れるが、
--   給与だけは意図して別扱いにする（docs/database.md 4-14）。
-- -----------------------------------------------------------------------------

alter table public.payslips      enable row level security;
alter table public.payslip_items enable row level security;
alter table public.payslips      force row level security;
alter table public.payslip_items force row level security;

revoke all on public.payslips, public.payslip_items from anon, authenticated;
-- 【重要】DELETE は誰にも与えない
grant select, insert, update on public.payslips      to authenticated;
grant select, insert, update on public.payslip_items to authenticated;

drop policy if exists payslips_select on public.payslips;
create policy payslips_select on public.payslips
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

drop policy if exists payslips_insert on public.payslips;
create policy payslips_insert on public.payslips
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists payslips_update on public.payslips;
create policy payslips_update on public.payslips
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

drop policy if exists payslip_items_select on public.payslip_items;
create policy payslip_items_select on public.payslip_items
  for select to authenticated
  using (
    exists (
      select 1 from public.payslips p
       where p.id = payslip_items.payslip_id
         and (
           (select app.has_role(p.organization_id, 'admin'))
           or p.member_id = (select app.current_member_id(p.organization_id))
         )
    )
  );

drop policy if exists payslip_items_insert on public.payslip_items;
create policy payslip_items_insert on public.payslip_items
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists payslip_items_update on public.payslip_items;
create policy payslip_items_update on public.payslip_items
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 6. 保存（admin 以上）
--
-- 【合計は行から計算する】
--   支給の合計 − 控除の合計 = 差引支給額。
--   合計を引数で受け取らないので、行と合わない明細は作れない。
--
-- 【番号は作成時に払い出す】
--   請求書と同じ考え方。破棄しても番号は消費したままにして、欠番を作らない。
--   invoice_counters は doc_type を持つ設計なので、'payslip' で別の連番になる。
-- =============================================================================

create or replace function app.save_payslip(
  target_payslip_id uuid,
  target_member_id  uuid,
  target_kind       text,
  target_year       integer,
  target_month      integer,
  target_pay_date   date,
  target_note       text,
  target_items      jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  gross       bigint := 0;
  deduction   bigint := 0;
  prefix      text;
  seq         integer;
  number_     text;
  new_id      uuid;
  created     boolean := false;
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

  if target_kind not in ('salary', 'contract') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if section_ = 'earning' then gross := gross + amount_;
    else deduction := deduction + amount_;
    end if;
  end loop;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id       = target_member_id,
           kind            = kind_,
           year            = target_year,
           month           = target_month,
           pay_date        = target_pay_date,
           recipient_snapshot = jsonb_build_object(
             'name', coalesce(m.display_name, m.invited_email),
             'email', m.invited_email,
             'employee_code', m.employee_code
           ),
           gross_total     = gross,
           deduction_total = deduction,
           net_total       = gross - deduction,
           note            = nullif(btrim(coalesce(target_note, '')), ''),
           recipients      = case when array_length(slip.recipients, 1) is null
                                  then array[m.invited_email] else slip.recipients end,
           status          = 'pending_approval',
           updated_by      = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る ──────────────────────────────────────────
    created := true;

    select coalesce(value #>> '{}', 'PAY') into prefix
      from public.organization_settings
     where organization_id = org and key = 'payslip_number_prefix';
    prefix := coalesce(nullif(btrim(coalesce(prefix, '')), ''), 'PAY');

    seq := app.next_invoice_sequence(org, target_year, 'payslip');
    number_ := prefix || '-' || target_year::text || '-' || lpad(seq::text, 4, '0');

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total, note, recipients,
      status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      number_, seq, target_year,
      jsonb_build_object(
        'name', coalesce(m.display_name, m.invited_email),
        'email', m.invited_email,
        'employee_code', m.employee_code
      ),
      gross, deduction, gross - deduction,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction
  );
end;
$$;

comment on function app.save_payslip is
  '給与明細／支払明細書を保存する（admin 以上）。合計は行から計算し、引数では受け取らない。保存した時点では送信されない。';


-- =============================================================================
-- 7. 送信の開始と終了
--
--   請求書と同じく、送る前に PDF を確定させ、二重送信を状態で止める。
-- =============================================================================

create or replace function app.begin_payslip_send(
  target_payslip_id uuid,
  target_recipients text[],
  target_pdf_file_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  clean      text[];
  address    text;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status not in ('pending_approval', 'approved') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable',
                              'current_status', slip.status::text);
  end if;

  if target_pdf_file_id is null then
    return jsonb_build_object('ok', false, 'reason', 'pdf_required');
  end if;

  clean := '{}';
  foreach address in array coalesce(target_recipients, '{}') loop
    address := lower(btrim(address));
    if address = '' then continue; end if;
    if address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', address);
    end if;
    if not (address = any (clean)) then clean := array_append(clean, address); end if;
  end loop;

  if array_length(clean, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'recipient_required');
  end if;
  if array_length(clean, 1) > 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  update public.payslips
     set status        = 'sending',
         recipients    = clean,
         pdf_file_id   = target_pdf_file_id,
         approved_by   = coalesce(slip.approved_by, actor_id),
         approved_at   = coalesce(slip.approved_at, now()),
         send_attempts = slip.send_attempts + 1,
         last_send_attempt_at = now(),
         send_error    = null,
         updated_by    = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id, 'recipients', clean);
end;
$$;

comment on function app.begin_payslip_send is
  '給与明細の送信を始める（admin 以上）。二重送信は status = sending で止める。';

create or replace function app.finish_payslip_send(
  target_payslip_id uuid,
  succeeded boolean,
  failure_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip     public.payslips%rowtype;
  actor_id uuid;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;
  if slip.status <> 'sending' then
    return jsonb_build_object('ok', false, 'reason', 'not_sending',
                              'current_status', slip.status::text);
  end if;

  select member_id into actor_id from app.current_member(slip.organization_id);

  if succeeded then
    update public.payslips
       set status     = 'sent',
           sent_at    = now(),
           sent_by    = actor_id,
           send_error = null,
           updated_by = auth.uid()
     where id = slip.id;
  else
    update public.payslips
       set status     = 'approved',
           send_error = failure_message,
           updated_by = auth.uid()
     where id = slip.id;
  end if;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id, 'sent', succeeded);
end;
$$;

comment on function app.finish_payslip_send is
  '送信の結果を記録する。失敗したら「承認済み・未送信」に戻し、再送できるようにする。';


-- =============================================================================
-- 8. 破棄
--
--   送信済みの明細を直す唯一の方法。番号は消費したまま残す。
-- =============================================================================

create or replace function app.discard_payslip(
  target_payslip_id uuid,
  reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status in ('sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable',
                              'current_status', slip.status::text);
  end if;

  update public.payslips
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         updated_by     = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id);
end;
$$;


-- -----------------------------------------------------------------------------
-- public の入口
-- -----------------------------------------------------------------------------

create or replace function public.save_payslip(
  target_payslip_id uuid, target_member_id uuid, target_kind text,
  target_year integer, target_month integer, target_pay_date date,
  target_note text, target_items jsonb
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_payslip(target_payslip_id, target_member_id, target_kind,
                          target_year, target_month, target_pay_date, target_note, target_items);
$$;

create or replace function public.begin_payslip_send(
  target_payslip_id uuid, target_recipients text[], target_pdf_file_id uuid
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.begin_payslip_send(target_payslip_id, target_recipients, target_pdf_file_id);
$$;

create or replace function public.finish_payslip_send(
  target_payslip_id uuid, succeeded boolean, failure_message text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.finish_payslip_send(target_payslip_id, succeeded, failure_message);
$$;

create or replace function public.discard_payslip(
  target_payslip_id uuid, reason text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.discard_payslip(target_payslip_id, reason);
$$;

revoke execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  from public, anon;
revoke execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  from public, anon;
grant execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  to authenticated;
grant execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  to authenticated;

revoke execute on function app.begin_payslip_send(uuid, text[], uuid) from public, anon;
revoke execute on function public.begin_payslip_send(uuid, text[], uuid) from public, anon;
grant execute on function app.begin_payslip_send(uuid, text[], uuid) to authenticated;
grant execute on function public.begin_payslip_send(uuid, text[], uuid) to authenticated;

revoke execute on function app.finish_payslip_send(uuid, boolean, text) from public, anon;
revoke execute on function public.finish_payslip_send(uuid, boolean, text) from public, anon;
grant execute on function app.finish_payslip_send(uuid, boolean, text) to authenticated;
grant execute on function public.finish_payslip_send(uuid, boolean, text) to authenticated;

revoke execute on function app.discard_payslip(uuid, text) from public, anon;
revoke execute on function public.discard_payslip(uuid, text) from public, anon;
grant execute on function app.discard_payslip(uuid, text) to authenticated;
grant execute on function public.discard_payslip(uuid, text) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 026_line.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 026. LINE 通知（段 1）
--
-- 【何をするものか】
--   公式アカウントから本人の LINE へ通知を送る。一方向の送信だけを扱う。
--   LINE から申請する（LIFF）・LINE でログインする、は別の段で足す。
--
-- 【紐付けは本人にやってもらう】
--   管理者が全員の LINE ID を集めて回る運用は現実的でない。
--   本人がアプリで 6 桁の連携コードを出し、公式アカウントのトークに送る。
--   Webhook がコードを照合して紐付ける。管理者の手は一切要らない。
--
-- 【LINE のユーザー ID は会社ごとに違う】
--   同じ人でも、公式アカウントが変われば別の ID になる（チャネル単位）。
--   そのため ID は「組織 × LINE ユーザー」で一意にする。
--
-- 【無料枠を越えない】
--   公式アカウントの無料プランは月 200 通まで。越えると送れずに止まる。
--   送った通数を 1 通ずつ記録し、上限に達したら送信をやめて記録だけ残す。
--   気づかないうちに有料プランが必要な状態になることを防ぐ。
--
-- 【通知の失敗で業務を止めない】
--   通知は業務の付随物であって、業務そのものではない。
--   送れなくても経費の承認や請求書の発行は成立する。
--   そのため送信記録は「失敗」も含めて残し、呼び出し側は先へ進む。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 状態
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'line_account_status') then
    create type app.line_account_status as enum (
      'pending',  -- 連携コードを出したが、まだ届いていない
      'linked',   -- 紐付け済み。通知が届く
      'unlinked', -- 本人か管理者が解除した
      'blocked'   -- 公式アカウントをブロックされた（送っても届かない）
    );
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'line_message_status') then
    create type app.line_message_status as enum (
      'sent',    -- 送れた
      'failed',  -- 送ろうとして失敗した
      'skipped'  -- 送らなかった（上限に達した・相手が未連携など）
    );
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 2. メンバーと LINE の紐付け
-- -----------------------------------------------------------------------------

create table if not exists public.line_accounts (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,

  -- 紐付くまでは null。LINE 側のユーザー ID（U で始まる 33 文字）
  line_user_id    text,
  -- LINE に登録されている表示名。本人確認の目安として画面に出す
  display_name    text,

  status          app.line_account_status not null default 'pending',

  -- 6 桁の連携コード。使い終わったら消す（再利用させない）
  link_code       text,
  link_code_expires_at timestamptz,

  linked_at       timestamptz,
  unlinked_at     timestamptz,
  blocked_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 1 人につき 1 行
  unique (organization_id, member_id),

  constraint line_accounts_linked_has_user_id check (
    status <> 'linked' or line_user_id is not null
  )
);

comment on table public.line_accounts is
  'メンバーと LINE の紐付け。本人が出した 6 桁のコードを公式アカウントのトークへ送ると紐付く。';

comment on column public.line_accounts.line_user_id is
  'LINE のユーザー ID。同じ人でも公式アカウント（チャネル）が違えば別の ID になるため、組織ごとに一意にする。';

-- 同じ LINE ユーザーを 2 人のメンバーに紐付けない
create unique index if not exists line_accounts_user_unique
  on public.line_accounts (organization_id, line_user_id)
  where line_user_id is not null;

-- Webhook はコードだけを手がかりに探す。期限切れは呼び出し側で弾く
create unique index if not exists line_accounts_link_code_unique
  on public.line_accounts (link_code)
  where link_code is not null;

drop trigger if exists line_accounts_set_updated_at on public.line_accounts;
create trigger line_accounts_set_updated_at
  before update on public.line_accounts
  for each row execute function app.set_updated_at();


-- -----------------------------------------------------------------------------
-- 3. 送信の記録
--
--   無料枠の管理に使うため、送れなかったものも含めて 1 通 1 行で残す。
-- -----------------------------------------------------------------------------

create table if not exists public.line_messages (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  line_account_id uuid references public.line_accounts (id) on delete restrict,
  -- 何の出来事で送ったか。設定の on / off と同じ値を使う
  event_type      text not null,
  -- 送った本文。後から「何を送ったか」を確認できるようにする
  body            text not null,

  status          app.line_message_status not null,
  -- 失敗・見送りの理由
  reason          text,

  sent_at         timestamptz,
  created_at      timestamptz not null default now()
);

comment on table public.line_messages is
  'LINE の送信記録。無料枠（月 200 通）の管理に使うため、送れなかったものも残す。';

-- 月ごとの通数を数えるための索引
create index if not exists line_messages_month_idx
  on public.line_messages (organization_id, created_at desc);


-- -----------------------------------------------------------------------------
-- 4. RLS
--
--   本人は自分の紐付けを見られる。admin 以上は全員分を見られる。
--   書き込みはすべて SECURITY DEFINER の関数を通すため、
--   authenticated には INSERT / UPDATE を与えない。
-- -----------------------------------------------------------------------------

alter table public.line_accounts enable row level security;
alter table public.line_messages enable row level security;
alter table public.line_accounts force row level security;
alter table public.line_messages force row level security;

revoke all on public.line_accounts, public.line_messages from anon, authenticated;
grant select on public.line_accounts to authenticated;
grant select on public.line_messages to authenticated;

drop policy if exists line_accounts_select on public.line_accounts;
create policy line_accounts_select on public.line_accounts
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- 送信記録は admin 以上だけ。誰に何を送ったかは運用の情報
drop policy if exists line_messages_select on public.line_messages;
create policy line_messages_select on public.line_messages
  for select to authenticated
  using ((select app.has_role(organization_id, 'admin')));


-- =============================================================================
-- 5. 連携コードの発行（本人）
--
--   コードは 6 桁の数字。10 分で切れる。
--   桁数を増やしても打ち間違いが増えるだけなので、短い有効期限で守る。
-- =============================================================================

create or replace function app.issue_line_link_code(target_organization_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
  code     text;
  attempts integer := 0;
begin
  select member_id into actor_id from app.current_member(target_organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 万に一つの重複に備えて数回試す
  loop
    attempts := attempts + 1;
    code := lpad((floor(random() * 1000000))::integer::text, 6, '0');
    exit when not exists (select 1 from public.line_accounts where link_code = code);
    if attempts >= 10 then
      return jsonb_build_object('ok', false, 'reason', 'code_generation_failed');
    end if;
  end loop;

  insert into public.line_accounts (
    organization_id, member_id, status, link_code, link_code_expires_at, created_by, updated_by
  ) values (
    target_organization_id, actor_id, 'pending', code, now() + interval '10 minutes',
    auth.uid(), auth.uid()
  )
  on conflict (organization_id, member_id) do update
    set status               = 'pending',
        link_code            = excluded.link_code,
        link_code_expires_at = excluded.link_code_expires_at,
        updated_by           = auth.uid();

  return jsonb_build_object('ok', true, 'code', code, 'expires_in_minutes', 10);
end;
$$;

comment on function app.issue_line_link_code is
  '自分の LINE を紐付けるための 6 桁のコードを出す（10 分有効）。他人の分は出せない。';


-- =============================================================================
-- 6. 紐付け（Webhook から。service_role で呼ぶ）
-- =============================================================================

create or replace function app.link_line_account(
  target_code         text,
  target_line_user_id text,
  target_display_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  row_ public.line_accounts%rowtype;
begin
  if target_code is null or target_line_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_input');
  end if;

  select * into row_ from public.line_accounts
   where link_code = btrim(target_code)
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'code_not_found');
  end if;
  if row_.link_code_expires_at is null or row_.link_code_expires_at < now() then
    return jsonb_build_object('ok', false, 'reason', 'code_expired');
  end if;

  -- 同じ LINE が別のメンバーに紐付いていたら、そちらを先に外す。
  -- 端末の持ち主が変わった場合に、古い紐付けが残って誤送信するのを防ぐ。
  update public.line_accounts
     set line_user_id = null,
         status       = 'unlinked',
         unlinked_at  = now()
   where organization_id = row_.organization_id
     and line_user_id    = target_line_user_id
     and id <> row_.id;

  update public.line_accounts
     set line_user_id         = target_line_user_id,
         display_name         = nullif(btrim(coalesce(target_display_name, '')), ''),
         status               = 'linked',
         linked_at            = now(),
         unlinked_at          = null,
         blocked_at           = null,
         link_code            = null,
         link_code_expires_at = null
   where id = row_.id;

  return jsonb_build_object('ok', true, 'organization_id', row_.organization_id,
                            'member_id', row_.member_id);
end;
$$;

comment on function app.link_line_account is
  'Webhook から呼ぶ。コードが合えば紐付ける。使ったコードはその場で消す（再利用させない）。';


-- =============================================================================
-- 7. 解除とブロック
-- =============================================================================

create or replace function app.unlink_line_account(target_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  row_       public.line_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into row_ from public.line_accounts where member_id = target_member_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_linked');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(row_.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 本人は自分の分を、admin 以上は全員分を外せる
  if actor_id <> target_member_id
     and app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  update public.line_accounts
     set line_user_id         = null,
         status               = 'unlinked',
         unlinked_at          = now(),
         link_code            = null,
         link_code_expires_at = null,
         updated_by           = auth.uid()
   where id = row_.id;

  return jsonb_build_object('ok', true);
end;
$$;

-- ブロックされたら送信をやめる。Webhook の unfollow から呼ぶ
create or replace function app.mark_line_blocked(target_line_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  affected integer;
begin
  update public.line_accounts
     set status     = 'blocked',
         blocked_at = now()
   where line_user_id = target_line_user_id
     and status = 'linked';

  get diagnostics affected = row_count;
  return jsonb_build_object('ok', true, 'updated', affected);
end;
$$;


-- =============================================================================
-- 8. 送信の記録と、今月の通数
--
--   無料枠の判断は「今月すでに何通送ったか」で行う。
--   日付は JST で数える（UTC で数えると月初と月末がずれる）。
-- =============================================================================

create or replace function app.line_sent_this_month(target_organization_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
    from public.line_messages
   where organization_id = target_organization_id
     and status = 'sent'
     and (created_at at time zone 'Asia/Tokyo')::date
         >= date_trunc('month', app.today_jst())::date;
$$;

comment on function app.line_sent_this_month is
  '今月すでに送った通数（JST）。無料枠 200 通に達したかの判断に使う。';

create or replace function app.record_line_message(
  target_organization_id uuid,
  target_line_account_id uuid,
  target_event_type      text,
  target_body            text,
  target_status          text,
  target_reason          text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_id uuid;
begin
  if target_status not in ('sent', 'failed', 'skipped') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_status');
  end if;

  insert into public.line_messages (
    organization_id, line_account_id, event_type, body, status, reason, sent_at
  ) values (
    target_organization_id, target_line_account_id, target_event_type, target_body,
    target_status::app.line_message_status,
    nullif(btrim(coalesce(target_reason, '')), ''),
    case when target_status = 'sent' then now() else null end
  )
  returning id into new_id;

  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;


-- -----------------------------------------------------------------------------
-- 9. public の入口と権限
--
--   本人が呼ぶのは「コードを出す」「解除する」の 2 つだけ。
--   紐付け・ブロック・記録は Webhook とサーバー側から service_role で呼ぶため、
--   authenticated には渡さない。
-- -----------------------------------------------------------------------------

create or replace function public.issue_line_link_code(target_organization_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.issue_line_link_code(target_organization_id);
$$;

create or replace function public.unlink_line_account(target_member_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.unlink_line_account(target_member_id);
$$;

-- Webhook とサーバー側から service_role で呼ぶもの。
-- Supabase のクライアントは public スキーマしか呼べないため、入口だけ用意する。
create or replace function public.link_line_account(
  target_code text, target_line_user_id text, target_display_name text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.link_line_account(target_code, target_line_user_id, target_display_name);
$$;

create or replace function public.mark_line_blocked(target_line_user_id text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.mark_line_blocked(target_line_user_id);
$$;

create or replace function public.record_line_message(
  target_organization_id uuid, target_line_account_id uuid, target_event_type text,
  target_body text, target_status text, target_reason text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.record_line_message(target_organization_id, target_line_account_id,
                                 target_event_type, target_body, target_status, target_reason);
$$;

revoke execute on function app.issue_line_link_code(uuid) from public, anon;
revoke execute on function public.issue_line_link_code(uuid) from public, anon;
grant execute on function app.issue_line_link_code(uuid) to authenticated;
grant execute on function public.issue_line_link_code(uuid) to authenticated;

revoke execute on function app.unlink_line_account(uuid) from public, anon;
revoke execute on function public.unlink_line_account(uuid) from public, anon;
grant execute on function app.unlink_line_account(uuid) to authenticated;
grant execute on function public.unlink_line_account(uuid) to authenticated;

-- 以下は service_role 専用。authenticated には渡さない
revoke execute on function app.link_line_account(text, text, text) from public, anon, authenticated;
revoke execute on function public.link_line_account(text, text, text)
  from public, anon, authenticated;
grant execute on function app.link_line_account(text, text, text) to service_role;
grant execute on function public.link_line_account(text, text, text) to service_role;

revoke execute on function app.mark_line_blocked(text) from public, anon, authenticated;
revoke execute on function public.mark_line_blocked(text) from public, anon, authenticated;
grant execute on function app.mark_line_blocked(text) to service_role;
grant execute on function public.mark_line_blocked(text) to service_role;

revoke execute on function app.record_line_message(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
revoke execute on function public.record_line_message(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function app.record_line_message(uuid, uuid, text, text, text, text)
  to service_role;
grant execute on function public.record_line_message(uuid, uuid, text, text, text, text)
  to service_role;
revoke execute on function app.line_sent_this_month(uuid) from public, anon;
grant execute on function app.line_sent_this_month(uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 027_payslip_visibility.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 027: 給与明細は、送られてから本人に見せる
--
-- 【何が問題だったか】
--   025 の payslips_select は「admin 以上、または本人」で、状態を見ていなかった。
--   そのため管理者が作りかけている明細（下書き・送信待ち）や、送る前に破棄した明細が、
--   本人の「給与明細」の一覧に出ていた。金額が確定する前の数字を本人が見てしまう。
--
-- 【どう直すか】
--   本人に見せるのは、一度でも送ったもの（sent_at が入っているもの）だけにする。
--     - 送信済み                     … 見える
--     - 送ったあとで破棄したもの     … 見える（本人の手元に PDF が届いているので、
--                                      「破棄された」ことが分かる方が混乱しない）
--     - 下書き・送信待ち・送る前の破棄 … 見えない
--   admin 以上は従来どおりすべて見える。
--   明細の行（payslip_items）も同じ条件にする。親が見えないのに行だけ見える状態を作らない。
--
-- 【何度流しても同じ結果になる】
--   Supabase の SQL Editor は複数の文を 1 つのトランザクションにまとめないため、
--   drop policy if exists → create policy の形にしている（docs/handover.md 2-3）。
-- =============================================================================

drop policy if exists payslips_select on public.payslips;
create policy payslips_select on public.payslips
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or (
      member_id = (select app.current_member_id(organization_id))
      and sent_at is not null
    )
  );

drop policy if exists payslip_items_select on public.payslip_items;
create policy payslip_items_select on public.payslip_items
  for select to authenticated
  using (
    exists (
      select 1 from public.payslips p
       where p.id = payslip_items.payslip_id
         and (
           (select app.has_role(p.organization_id, 'admin'))
           or (
             p.member_id = (select app.current_member_id(p.organization_id))
             and p.sent_at is not null
           )
         )
    )
  );

comment on policy payslips_select on public.payslips is
  'admin 以上はすべて。本人は一度でも送られた明細（sent_at あり）だけ。作りかけの明細を本人に見せない（027）。';

-- ═══════════════════════════════════════════════════════════════════════
-- 028_performance_client_optional.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 028. 実績の「クライアント」を会社設定で使う／使わないを選べるようにする
--
-- 【なぜ】
--   実績の標準は「どの現場で・だれが・何件」を見えるようにすること。
--   クライアント（その仕事の発注元・委託元）を記録する業務がない会社もある（利用者に確認、2026-10-11）。
--   これまでは必須だったため、取引先を登録しないと実績が 1 件も登録できなかった。
--
-- 【変えること】
--   1. performance_entries.client_id を空にできるようにする
--   2. app.save_performance_day を差し替える
--      - 会社設定 performance_client_enabled が true の会社: これまでどおり必須（無ければ client_required）
--      - false（既定）の会社: 受け取っても保存しない（null で入れる）
--
-- 【既存のデータ】
--   消さない・書き換えない。後から無効にした会社でも、それまでのクライアントは残る。
--
-- 何度流しても同じ結果になる（SQL Editor はトランザクションにならないため）。
-- =============================================================================

alter table public.performance_entries alter column client_id drop not null;

comment on column public.performance_entries.client_id is
  'その仕事の発注元（取引先）。会社設定 performance_client_enabled が true の会社だけ必須。false の会社では null（028）。';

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
  use_client boolean;
  v_client_id uuid;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  -- 会社設定: 実績にクライアント（発注元）を記録するか（既定は記録しない）
  use_client := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                           where organization_id = org and key = 'performance_client_enabled'), false);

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

    -- クライアントは会社設定で使う会社だけ必須（028）。使わない会社では受け取っても保存しない
    if use_client then
      if nullif(entry ->> 'client_id', '') is null then
        return jsonb_build_object('ok', false, 'reason', 'client_required', 'index', idx);
      end if;
      select * into v_client from public.partners
       where id = (entry ->> 'client_id')::uuid
         and organization_id = org
         and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
      end if;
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
      case when use_client then nullif(entry ->> 'client_id', '')::uuid end,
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
  '稼働日と実績明細をまとめて保存する。明細は全削除 → 再挿入。編集は当日のみ本人、未提出の過去日の新規登録は 3 日以内なら本人。クライアントは会社設定 performance_client_enabled のときだけ必須（028）。';

-- ═══════════════════════════════════════════════════════════════════════
-- 029_performance_master_delete_and_week.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 029. 実績のマスタ: キャリア＋会社名の組み合わせ・削除・現場の週のはじまり
--
-- 【利用者の指示 2026-10-23】
--   - キャリアの「コード」を「キャリア」、「表示名」を「会社名」と呼ぶ。
--     同じキャリアでも会社名が違えば別の行として登録できる（キャリア＋会社名＋現場の
--     3 つが全部同じときだけ重複として断る。現場の一意は従来どおり「行＋現場名」）。
--   - キャリア（会社名の行）と現場を削除できる。削除すると、その現場で登録した
--     過去の実績の明細も消す（データを軽くするため。利用者が選択）。
--     マスタの行そのものは、交通費（会計の記録）が参照しているため論理削除にする。
--     監査ログ（操作の記録）は改ざん防止のため消さない。
--   - 現場ごとに「週のはじまり（曜日）」を入れる（週次の集計に使う）。
--     既存の現場は未設定（null）。画面で入れるまで週次の集計には出ない。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- 1. キャリア: 論理削除の列と、一意の条件を「キャリア＋会社名」にする
alter table public.performance_carriers
  add column if not exists deleted_at timestamptz;

drop index if exists public.performance_carriers_code_unique;

create unique index if not exists performance_carriers_code_name_unique
  on public.performance_carriers (organization_id, code, name)
  where deleted_at is null;

comment on column public.performance_carriers.code is
  'キャリア（画面の呼び名。例 docomo）。同じキャリアでも会社名（name）が違えば別の行。';
comment on column public.performance_carriers.name is
  '会社名（画面の呼び名）。キャリア＋会社名の組み合わせで一意。';

-- 2. 現場: 週のはじまり
alter table public.performance_sites
  add column if not exists week_start text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'performance_sites_week_start_valid'
  ) then
    alter table public.performance_sites
      add constraint performance_sites_week_start_valid
      check (week_start is null or week_start in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'));
  end if;
end;
$$;

comment on column public.performance_sites.week_start is
  '週次の集計で、この現場の週が始まる曜日（mon〜sun）。未設定の現場は週次の集計に出ない。';

-- 3. 削除（現場、またはキャリア＝会社名の行）
--
--   実績の明細を物理削除し、マスタの行は論理削除する。
--   実行できるのは admin 以上（マスタの管理と同じ）。
create or replace function app.delete_performance_master(target_kind text, target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org        uuid;
  removed    integer := 0;
  sites_gone integer := 0;
begin
  if target_kind = 'site' then
    select organization_id into org from public.performance_sites
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'carrier' then
    select organization_id into org from public.performance_carriers
     where id = target_id and deleted_at is null
     for update;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;

  if org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not app.has_role(org, 'admin') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  if target_kind = 'site' then
    delete from public.performance_entries
     where organization_id = org and site_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
    sites_gone := 1;
  else
    delete from public.performance_entries
     where organization_id = org and carrier_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where carrier_id = target_id and organization_id = org and deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  end if;

  return jsonb_build_object('ok', true, 'deleted_entries', removed, 'deleted_sites', sites_gone);
end;
$$;

comment on function app.delete_performance_master is
  '実績の現場、またはキャリア（会社名の行）を削除する。実績の明細は物理削除、マスタは論理削除。admin 以上。';

create or replace function public.delete_performance_master(target_kind text, target_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_performance_master(target_kind, target_id);
$$;

revoke execute on function app.delete_performance_master(text, uuid) from public, anon;
revoke execute on function public.delete_performance_master(text, uuid) from public, anon;
grant execute on function app.delete_performance_master(text, uuid) to authenticated;
grant execute on function public.delete_performance_master(text, uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 030_performance_custom_items.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 030. 実績項目を会社ごとに変えられるようにする（項目の追加用の枠を 4 つ足す）
--
-- 【利用者の指示 2026-10-23】
--   実績項目（MNP・新規・UP・クレカ・でんき・光）そのものを、名前を変えたり、足したり、
--   使わないようにしたりしたい。
--
-- 【枠の方式にする】
--   項目ごとに列（<key>_count）を持つ作りを変えず、追加用の枠を 4 つ（extra1〜extra4）足す。
--   項目の名前・使う／使わないは会社設定（performance_item_labels / performance_items_hidden）で持つ。
--   これで項目は最大 10 になる。集計・CSV・入力の検査は今の仕組みのまま全部の枠を扱う。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- 1. 明細の件数の列と、キャリアごとの「使う」の列
alter table public.performance_entries
  add column if not exists extra1_count integer not null default 0,
  add column if not exists extra2_count integer not null default 0,
  add column if not exists extra3_count integer not null default 0,
  add column if not exists extra4_count integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'performance_entries_extra1_range') then
    alter table public.performance_entries
      add constraint performance_entries_extra1_range check (extra1_count between 0 and 999);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'performance_entries_extra2_range') then
    alter table public.performance_entries
      add constraint performance_entries_extra2_range check (extra2_count between 0 and 999);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'performance_entries_extra3_range') then
    alter table public.performance_entries
      add constraint performance_entries_extra3_range check (extra3_count between 0 and 999);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'performance_entries_extra4_range') then
    alter table public.performance_entries
      add constraint performance_entries_extra4_range check (extra4_count between 0 and 999);
  end if;
end;
$$;

alter table public.performance_carriers
  add column if not exists uses_extra1 boolean not null default false,
  add column if not exists uses_extra2 boolean not null default false,
  add column if not exists uses_extra3 boolean not null default false,
  add column if not exists uses_extra4 boolean not null default false;

-- 1 つも項目を使わないキャリアは入力できない（追加の枠も数える）
alter table public.performance_carriers drop constraint if exists performance_carriers_any_item;
alter table public.performance_carriers
  add constraint performance_carriers_any_item
  check (uses_mnp or uses_new or uses_up or uses_card or uses_denki or uses_hikari
      or uses_extra1 or uses_extra2 or uses_extra3 or uses_extra4);

-- キャリア（code）は 029 から画面で自由に入れる名前（例: ドコモ）になった。
-- 018 の「英小文字・数字・_ だけ」の制約が残っていると日本語のキャリアを登録できないため、長さだけを見る
alter table public.performance_carriers drop constraint if exists performance_carriers_code_format;
alter table public.performance_carriers drop constraint if exists performance_carriers_code_present;
alter table public.performance_carriers
  add constraint performance_carriers_code_present
  check (btrim(code) <> '' and char_length(code) <= 40);

-- 2. 集計のビューと関数に、追加の枠を足す（列の並びが変わるので作り直す）
drop view if exists public.v_performance_monthly_by_member;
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
  coalesce(sum(e.extra1_count), 0)::bigint as extra1_total,
  coalesce(sum(e.extra2_count), 0)::bigint as extra2_total,
  coalesce(sum(e.extra3_count), 0)::bigint as extra3_total,
  coalesce(sum(e.extra4_count), 0)::bigint as extra4_total,
  count(e.id)                              as entry_count
from public.performance_days d
left join public.performance_entries e on e.performance_day_id = d.id
where d.deleted_at is null
group by 1, 2, 3, 4;

comment on view public.v_performance_monthly_by_member is
  '社員別の月次集計。件数と稼働人日を整数で返すだけで、生産性（割り算）はアプリ側で計算する。';

grant select on public.v_performance_monthly_by_member to authenticated;

drop view if exists public.v_performance_monthly_breakdown;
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
  coalesce(sum(e.extra1_count), 0)::bigint as extra1_total,
  coalesce(sum(e.extra2_count), 0)::bigint as extra2_total,
  coalesce(sum(e.extra3_count), 0)::bigint as extra3_total,
  coalesce(sum(e.extra4_count), 0)::bigint as extra4_total,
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


drop function if exists public.performance_range_totals(uuid, date, date, uuid);
drop function if exists app.performance_range_totals(uuid, date, date, uuid);
-- 032 のあとにこのファイルを流し直したとき、事業で絞る版（引数 5 つ）が残っていると呼び出しが曖昧になるため消す
-- （032 を流し直すと作り直される）
drop function if exists public.performance_range_totals(uuid, date, date, uuid, uuid);
drop function if exists app.performance_range_totals(uuid, date, date, uuid, uuid);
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
  extra1_total   bigint,
  extra2_total   bigint,
  extra3_total   bigint,
  extra4_total   bigint,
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
    coalesce(sum(e.extra1_count), 0)::bigint                   as extra1_total,
    coalesce(sum(e.extra2_count), 0)::bigint                   as extra2_total,
    coalesce(sum(e.extra3_count), 0)::bigint                   as extra3_total,
    coalesce(sum(e.extra4_count), 0)::bigint                   as extra4_total,
    count(e.id)                                                as entry_count
  from public.performance_days d
  left join public.performance_entries e on e.performance_day_id = d.id
  where d.organization_id = target_org
    and d.deleted_at is null
    and d.work_date between range_from and range_to
    and (target_member is null or d.member_id = target_member);
$$;

comment on function app.performance_range_totals(uuid, date, date, uuid) is
  '期間の合計を整数で返す（RLS は呼び出した人の権限で効く）。前月比のように月の途中で区切る集計に使う。割り算はアプリ側で行う。';

create or replace function public.performance_range_totals(
  target_org uuid, range_from date, range_to date, target_member uuid default null
)
returns table (
  worked_days bigint, submitted_days bigint,
  mnp_total bigint, new_total bigint, up_total bigint,
  card_total bigint, denki_total bigint, hikari_total bigint,
  extra1_total bigint, extra2_total bigint, extra3_total bigint, extra4_total bigint,
  entry_count bigint
)
language sql stable security invoker set search_path = public, pg_temp as $$
  select * from app.performance_range_totals(target_org, range_from, range_to, target_member);
$$;

revoke execute on function app.performance_range_totals(uuid, date, date, uuid) from public, anon;
revoke execute on function public.performance_range_totals(uuid, date, date, uuid) from public, anon;
grant execute on function app.performance_range_totals(uuid, date, date, uuid) to authenticated;
grant execute on function public.performance_range_totals(uuid, date, date, uuid) to authenticated;

-- 3. 実績の保存（028 の内容に、追加の枠の件数と「使う」の検査を足す）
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
  n_extra1 integer; n_extra2 integer; n_extra3 integer; n_extra4 integer;
  created    boolean;
  use_client boolean;
  v_client_id uuid;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  -- 会社設定: 実績にクライアント（発注元）を記録するか（既定は記録しない）
  use_client := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                           where organization_id = org and key = 'performance_client_enabled'), false);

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

    -- クライアントは会社設定で使う会社だけ必須（028）。使わない会社では受け取っても保存しない
    if use_client then
      if nullif(entry ->> 'client_id', '') is null then
        return jsonb_build_object('ok', false, 'reason', 'client_required', 'index', idx);
      end if;
      select * into v_client from public.partners
       where id = (entry ->> 'client_id')::uuid
         and organization_id = org
         and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
      end if;
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
      n_extra1 := coalesce((entry ->> 'extra1')::integer, 0);
      n_extra2 := coalesce((entry ->> 'extra2')::integer, 0);
      n_extra3 := coalesce((entry ->> 'extra3')::integer, 0);
      n_extra4 := coalesce((entry ->> 'extra4')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999
    or n_extra1 not between 0 and 999 or n_extra2 not between 0 and 999 or n_extra3 not between 0 and 999 or n_extra4 not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0)
    or (not v_carrier.uses_extra1 and n_extra1 > 0)
    or (not v_carrier.uses_extra2 and n_extra2 > 0)
    or (not v_carrier.uses_extra3 and n_extra3 > 0)
    or (not v_carrier.uses_extra4 and n_extra4 > 0) then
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
      extra1_count, extra2_count, extra3_count, extra4_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      case when use_client then nullif(entry ->> 'client_id', '')::uuid end,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      coalesce((entry ->> 'extra1')::integer, 0),
      coalesce((entry ->> 'extra2')::integer, 0),
      coalesce((entry ->> 'extra3')::integer, 0),
      coalesce((entry ->> 'extra4')::integer, 0),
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
  '稼働日と実績明細をまとめて保存する。明細は全削除 → 再挿入。編集は当日のみ本人、未提出の過去日の新規登録は 3 日以内なら本人。クライアントは会社設定 performance_client_enabled のときだけ必須（028）。項目は MNP〜光と追加の枠 extra1〜4（030）。';

-- ═══════════════════════════════════════════════════════════════════════
-- 031_member_payroll_profiles.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 031. 人ごとの給与計算の設定（ADR 0018）
--
-- 【利用者の指示 2026-10-23】
--   「総額を入れると控除額等も自動計算できると超いい」
--   控除の計算には人ごとの事情が要る（社会保険・雇用保険の加入、標準報酬月額、
--   生年月日＝介護保険の対象か、扶養親族等の数、住民税の月額、業務委託の源泉の区分）。
--   それを 1 人 1 行で持つ。
--
-- 【見られるのは admin 以上だけ】
--   生年月日・住民税額は個人の情報で、給与明細と同じく閲覧専用の人にも見せない。
--   本人にも画面では見せない（明細の PDF に出る金額で足りる）。
--
-- 【DELETE は作らない】
--   メンバーを外しても行は残す（過去の明細の計算の前提を追えるように）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

create table if not exists public.member_payroll_profiles (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id) on delete restrict,

  birth_date            date,
  social_insurance      boolean not null default false,
  employment_insurance  boolean not null default false,
  -- 健康保険の標準報酬月額（決定通知書の額）。null ならその月の総額から仮に決める
  standard_monthly      integer,
  withholding_column    text    not null default 'kou',
  dependents            integer not null default 0,
  resident_tax_june     integer not null default 0,
  resident_tax_monthly  integer not null default 0,
  contract_withholding  text    not null default 'none',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  unique (organization_id, member_id),

  constraint member_payroll_profiles_column_valid
    check (withholding_column in ('kou', 'otsu')),
  constraint member_payroll_profiles_contract_valid
    check (contract_withholding in ('none', 'fee', 'salesperson')),
  constraint member_payroll_profiles_dependents_valid
    check (dependents between 0 and 20),
  constraint member_payroll_profiles_standard_valid
    check (standard_monthly is null or standard_monthly between 58000 and 1390000),
  constraint member_payroll_profiles_resident_valid
    check (resident_tax_june between 0 and 10000000 and resident_tax_monthly between 0 and 10000000)
);

comment on table public.member_payroll_profiles is
  '人ごとの給与計算の設定（社会保険・雇用保険の加入、標準報酬月額、生年月日、扶養親族等の数、住民税、業務委託の源泉）。admin 以上だけが見られる（031）。';

drop trigger if exists member_payroll_profiles_set_updated_at on public.member_payroll_profiles;
create trigger member_payroll_profiles_set_updated_at
  before update on public.member_payroll_profiles
  for each row execute function app.set_updated_at();

alter table public.member_payroll_profiles enable row level security;
alter table public.member_payroll_profiles force row level security;
revoke all on public.member_payroll_profiles from anon, authenticated;
grant select, insert, update on public.member_payroll_profiles to authenticated;

drop policy if exists member_payroll_profiles_select on public.member_payroll_profiles;
create policy member_payroll_profiles_select on public.member_payroll_profiles
  for select to authenticated
  using ((select app.has_role(organization_id, 'admin')));

-- メンバーが同じ会社の人であることも確かめる（他社のメンバーの行を作らせない）
drop policy if exists member_payroll_profiles_insert on public.member_payroll_profiles;
create policy member_payroll_profiles_insert on public.member_payroll_profiles
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.organization_members m
       where m.id = member_payroll_profiles.member_id
         and m.organization_id = member_payroll_profiles.organization_id
    )
  );

drop policy if exists member_payroll_profiles_update on public.member_payroll_profiles;
create policy member_payroll_profiles_update on public.member_payroll_profiles
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.organization_members m
       where m.id = member_payroll_profiles.member_id
         and m.organization_id = member_payroll_profiles.organization_id
    )
  );

-- ═══════════════════════════════════════════════════════════════════════
-- 032_performance_businesses.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 032. 実績の「事業」（1 つの会社で複数の事業の実績を管理する。ADR 0019）
--
-- 【利用者の指示 2026-10-24】
--   1 社で複数の事業の実績を管理したい。事業を足すと画面が増え、実績を自由に決められるように。
--   選択: 「項目も階層の名前も事業ごとに自由」
--     例: 携帯販売 = キャリア → 会社名 → 現場（MNP・新規・UP …）
--         保険     = 保険会社 → 商品（契約件数・見込み …）
--
-- 【作り】
--   - performance_businesses に事業を 1 行ずつ持つ。階層の呼び名（1〜3 段目。2 段目は使わなくてよい）、
--     項目の名前と使う項目、生産性・案件数に入れる項目を事業ごとに持つ。
--   - キャリア（1 段目の行）は必ずどれかの事業に属する（business_id）。現場と明細はキャリアを通じて事業に属する。
--   - 件数の列（mnp_count 〜 extra4_count の 10 枠）は今のまま。枠の名前を事業ごとに付け替えて使う。
--   - 既存の会社には、今の実績（キャリア・現場・明細）をそのまま「携帯販売」という事業として引き継ぐ。
--     項目の名前と使う項目は、会社設定（performance_item_labels / performance_items_hidden）から写す。
--
-- 【ついでに直すもの】
--   期間の合計（performance_range_totals）の稼働人日が、会社全体で数えると「日付の数」になっていた
--   （2 人が同じ日に稼働しても 1 と数えていた）。人 × 日で数えるように直す。前月比の生産性に効く。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- 1. 事業
create table if not exists public.performance_businesses (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  name            text not null,
  -- 階層の呼び名。2 段目が null なら 2 段目は使わない（1 段目 → 3 段目）
  level1_label    text not null default 'キャリア',
  level2_label    text          default '会社名',
  level3_label    text not null default '現場',

  -- 項目（10 枠）の名前と、使う項目（画面に出す順）
  item_labels        jsonb  not null default '{}'::jsonb,
  items_visible      text[] not null default array['mnp', 'new', 'up', 'card', 'denki', 'hikari'],
  -- 生産性（件数 ÷ 稼働人日）の分子に入れる項目と、「〇〇のみ」で見る項目（null なら出さない）
  productivity_items text[] not null default array['mnp', 'new'],
  focus_item         text            default 'mnp',
  -- 案件数に入れる項目
  case_items         text[] not null default array['mnp', 'new', 'up'],

  sort_order      integer not null default 0,
  is_active       boolean not null default true,
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  unique (organization_id, id),

  constraint performance_businesses_name_present
    check (btrim(name) <> '' and char_length(name) <= 40),
  constraint performance_businesses_levels_present
    check (btrim(level1_label) <> '' and char_length(level1_label) <= 20
       and btrim(level3_label) <> '' and char_length(level3_label) <= 20
       and (level2_label is null or (btrim(level2_label) <> '' and char_length(level2_label) <= 20))),
  constraint performance_businesses_items_valid
    check (cardinality(items_visible) between 1 and 10
       and items_visible <@ array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4']
       and productivity_items <@ array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4']
       and case_items <@ array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4']
       and (focus_item is null or focus_item in ('mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4')))
);

comment on table public.performance_businesses is
  '実績の事業（032）。階層の呼び名・項目の名前・使う項目・生産性と案件数の数え方を事業ごとに持つ。キャリア（1 段目）が事業に属する。';

create unique index if not exists performance_businesses_name_unique
  on public.performance_businesses (organization_id, name)
  where deleted_at is null;

drop trigger if exists performance_businesses_set_updated_at on public.performance_businesses;
create trigger performance_businesses_set_updated_at
  before update on public.performance_businesses
  for each row execute function app.set_updated_at();

alter table public.performance_businesses enable row level security;
alter table public.performance_businesses force row level security;
revoke all on public.performance_businesses from anon, authenticated;
grant select, insert, update on public.performance_businesses to authenticated;

drop policy if exists performance_businesses_select on public.performance_businesses;
create policy performance_businesses_select on public.performance_businesses
  for select to authenticated
  using ((select app.is_member(organization_id)));

drop policy if exists performance_businesses_insert on public.performance_businesses;
create policy performance_businesses_insert on public.performance_businesses
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists performance_businesses_update on public.performance_businesses;
create policy performance_businesses_update on public.performance_businesses
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- 2. 既存の会社に「携帯販売」を作り、会社設定の項目の名前と使う項目を写す
--    （キャリアがある会社と、実績を使う設定の会社だけ）
insert into public.performance_businesses (organization_id, name, item_labels, items_visible)
select
  o.id,
  '携帯販売',
  coalesce((select s.value from public.organization_settings s
             where s.organization_id = o.id and s.key = 'performance_item_labels'
               and jsonb_typeof(s.value) = 'object'), '{}'::jsonb),
  coalesce(
    nullif(array(
      select slot from unnest(array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4'])
             with ordinality as t(slot, ord)
       where not (slot = any (coalesce(
         (select array(select jsonb_array_elements_text(s.value)) from public.organization_settings s
           where s.organization_id = o.id and s.key = 'performance_items_hidden'
             and jsonb_typeof(s.value) = 'array'),
         array['extra1', 'extra2', 'extra3', 'extra4'])))
       order by ord
    ), '{}'),
    array['mnp'])
from public.organizations o
where (exists (select 1 from public.performance_carriers c where c.organization_id = o.id)
       or exists (select 1 from public.organization_settings s
                   where s.organization_id = o.id and s.key = 'performance_enabled' and s.value = 'true'::jsonb))
  and not exists (select 1 from public.performance_businesses b where b.organization_id = o.id);

-- 3. キャリアを事業に属させる
alter table public.performance_carriers
  add column if not exists business_id uuid;

update public.performance_carriers c
   set business_id = (select b.id from public.performance_businesses b
                       where b.organization_id = c.organization_id and b.deleted_at is null
                       order by b.sort_order, b.created_at limit 1)
 where c.business_id is null;

-- 事業を指定せずにキャリアを足したとき（古いアプリ・試験のデータ）は、その会社の最初の事業に入れる。
-- 事業がまだ無い会社なら「携帯販売」を作る
create or replace function app.assign_performance_business()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.business_id is null then
    select b.id into new.business_id from public.performance_businesses b
     where b.organization_id = new.organization_id and b.deleted_at is null
     order by b.sort_order, b.created_at limit 1;
    if new.business_id is null then
      insert into public.performance_businesses (organization_id, name, created_by, updated_by)
      values (new.organization_id, '携帯販売', auth.uid(), auth.uid())
      returning id into new.business_id;
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function app.assign_performance_business() from public, anon, authenticated;

drop trigger if exists performance_carriers_assign_business on public.performance_carriers;
create trigger performance_carriers_assign_business
  before insert on public.performance_carriers
  for each row execute function app.assign_performance_business();

alter table public.performance_carriers
  alter column business_id set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'performance_carriers_business_fk') then
    alter table public.performance_carriers
      add constraint performance_carriers_business_fk
      foreign key (organization_id, business_id)
      references public.performance_businesses (organization_id, id) on delete restrict;
  end if;
end;
$$;

-- 同じキャリア＋会社名でも、事業が違えば別の行として登録できる
drop index if exists public.performance_carriers_code_name_unique;
create unique index if not exists performance_carriers_business_code_name_unique
  on public.performance_carriers (organization_id, business_id, code, name)
  where deleted_at is null;

create index if not exists performance_carriers_business_idx
  on public.performance_carriers (business_id);

comment on column public.performance_carriers.business_id is
  'この行（1 段目＋2 段目）が属する事業（032）。現場と実績の明細は、この行を通じて事業に属する。';

-- 4. 事業ごとの社員別の月次集計
--    稼働人日は「その事業の明細がある 人 × 日」。会社全体の集計（v_performance_monthly_by_member）とは別に持つ
drop view if exists public.v_performance_monthly_by_member_business;
create view public.v_performance_monthly_by_member_business
with (security_invoker = true) as
select
  d.organization_id,
  d.member_id,
  c.business_id,
  extract(year  from d.work_date)::integer as year,
  extract(month from d.work_date)::integer as month,
  count(distinct d.work_date)              as worked_days,
  coalesce(sum(e.mnp_count),    0)::bigint as mnp_total,
  coalesce(sum(e.new_count),    0)::bigint as new_total,
  coalesce(sum(e.up_count),     0)::bigint as up_total,
  coalesce(sum(e.card_count),   0)::bigint as card_total,
  coalesce(sum(e.denki_count),  0)::bigint as denki_total,
  coalesce(sum(e.hikari_count), 0)::bigint as hikari_total,
  coalesce(sum(e.extra1_count), 0)::bigint as extra1_total,
  coalesce(sum(e.extra2_count), 0)::bigint as extra2_total,
  coalesce(sum(e.extra3_count), 0)::bigint as extra3_total,
  coalesce(sum(e.extra4_count), 0)::bigint as extra4_total,
  count(e.id)                              as entry_count
from public.performance_days d
join public.performance_entries e on e.performance_day_id = d.id
join public.performance_carriers c on c.id = e.carrier_id
where d.deleted_at is null
  and d.worked
group by 1, 2, 3, 4, 5;

comment on view public.v_performance_monthly_by_member_business is
  '事業ごと・社員別の月次集計（032）。稼働人日はその事業の明細がある日の数。割り算はアプリ側で行う。';

grant select on public.v_performance_monthly_by_member_business to authenticated;

-- 5. 期間の合計: 事業で絞れるようにし、稼働人日を「人 × 日」で数える
drop function if exists public.performance_range_totals(uuid, date, date, uuid);
drop function if exists app.performance_range_totals(uuid, date, date, uuid);
drop function if exists public.performance_range_totals(uuid, date, date, uuid, uuid);
drop function if exists app.performance_range_totals(uuid, date, date, uuid, uuid);

create function app.performance_range_totals(
  target_org uuid,
  range_from date,
  range_to date,
  target_member uuid default null,
  target_business uuid default null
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
  extra1_total   bigint,
  extra2_total   bigint,
  extra3_total   bigint,
  extra4_total   bigint,
  entry_count    bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with days as (
    select d.id, d.member_id, d.work_date, d.worked
      from public.performance_days d
     where d.organization_id = target_org
       and d.deleted_at is null
       and d.work_date between range_from and range_to
       and (target_member is null or d.member_id = target_member)
  ),
  ents as (
    select e.*, days.member_id, days.work_date
      from public.performance_entries e
      join days on days.id = e.performance_day_id
      join public.performance_carriers c on c.id = e.carrier_id
     where target_business is null or c.business_id = target_business
  )
  select
    (case when target_business is null
          then (select count(distinct (member_id, work_date)) filter (where worked) from days)
          else (select count(distinct (member_id, work_date)) from ents) end)::bigint,
    (case when target_business is null
          then (select count(distinct (member_id, work_date)) from days)
          else (select count(distinct (member_id, work_date)) from ents) end)::bigint,
    (select coalesce(sum(mnp_count),    0) from ents)::bigint,
    (select coalesce(sum(new_count),    0) from ents)::bigint,
    (select coalesce(sum(up_count),     0) from ents)::bigint,
    (select coalesce(sum(card_count),   0) from ents)::bigint,
    (select coalesce(sum(denki_count),  0) from ents)::bigint,
    (select coalesce(sum(hikari_count), 0) from ents)::bigint,
    (select coalesce(sum(extra1_count), 0) from ents)::bigint,
    (select coalesce(sum(extra2_count), 0) from ents)::bigint,
    (select coalesce(sum(extra3_count), 0) from ents)::bigint,
    (select coalesce(sum(extra4_count), 0) from ents)::bigint,
    (select count(*) from ents)::bigint;
$$;

comment on function app.performance_range_totals(uuid, date, date, uuid, uuid) is
  '期間の合計を整数で返す（RLS は呼び出した人の権限で効く）。稼働人日は 人 × 日。事業を指定するとその事業の明細だけ（032）。割り算はアプリ側で行う。';

create function public.performance_range_totals(
  target_org uuid, range_from date, range_to date,
  target_member uuid default null, target_business uuid default null
)
returns table (
  worked_days bigint, submitted_days bigint,
  mnp_total bigint, new_total bigint, up_total bigint,
  card_total bigint, denki_total bigint, hikari_total bigint,
  extra1_total bigint, extra2_total bigint, extra3_total bigint, extra4_total bigint,
  entry_count bigint
)
language sql stable security invoker set search_path = public, pg_temp as $$
  select * from app.performance_range_totals(target_org, range_from, range_to, target_member, target_business);
$$;

revoke execute on function app.performance_range_totals(uuid, date, date, uuid, uuid) from public, anon;
revoke execute on function public.performance_range_totals(uuid, date, date, uuid, uuid) from public, anon;
grant execute on function app.performance_range_totals(uuid, date, date, uuid, uuid) to authenticated;
grant execute on function public.performance_range_totals(uuid, date, date, uuid, uuid) to authenticated;

-- 6. 削除: 事業ごと消せるようにする（その事業のキャリア・現場・明細もまとめて）
create or replace function app.delete_performance_master(target_kind text, target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org        uuid;
  removed    integer := 0;
  sites_gone integer := 0;
  remaining  integer;
begin
  if target_kind = 'site' then
    select organization_id into org from public.performance_sites
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'carrier' then
    select organization_id into org from public.performance_carriers
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'business' then
    select organization_id into org from public.performance_businesses
     where id = target_id and deleted_at is null
     for update;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;

  if org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not app.has_role(org, 'admin') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  if target_kind = 'site' then
    delete from public.performance_entries
     where organization_id = org and site_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
    sites_gone := 1;
  elsif target_kind = 'carrier' then
    delete from public.performance_entries
     where organization_id = org and carrier_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where carrier_id = target_id and organization_id = org and deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  else
    -- 最後の 1 つは消さない（実績の画面が使えなくなるため）
    select count(*) into remaining from public.performance_businesses
     where organization_id = org and deleted_at is null and id <> target_id;
    if remaining = 0 then
      return jsonb_build_object('ok', false, 'reason', 'last_business');
    end if;

    delete from public.performance_entries e
     using public.performance_carriers c
     where e.organization_id = org and e.carrier_id = c.id and c.business_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites s
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
      from public.performance_carriers c
     where s.organization_id = org and s.carrier_id = c.id and c.business_id = target_id
       and s.deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where organization_id = org and business_id = target_id and deleted_at is null;

    update public.performance_businesses
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  end if;

  return jsonb_build_object('ok', true, 'deleted_entries', removed, 'deleted_sites', sites_gone);
end;
$$;

comment on function app.delete_performance_master is
  '実績の現場・キャリア（会社名の行）・事業を削除する。実績の明細は物理削除、マスタは論理削除。最後の事業は消せない。admin 以上（029・032）。';

-- ═══════════════════════════════════════════════════════════════════════
-- 033_member_health_prefecture.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 033. 人ごとの健康保険（協会けんぽ）の都道府県（ADR 0018 の追記）
--
-- 【利用者の指示 2026-10-25】
--   「従業員によって都道府県を指定できるようにしたい。人ごとの設定の欄で」
--
-- 【何で決まるか】
--   協会けんぽの料率は、本人の住所ではなく、加入している事業所（適用事業所）の都道府県で決まる。
--   支店などを別の都道府県で適用事業所にしていて、そこで加入している人だけ、会社の設定と違う
--   都道府県になる。null は「会社の設定と同じ」。
--
-- 値は rates.ts の都道府県のコード（tokyo など）。正しいコードかはアプリ側で確かめ、
-- ここでは形だけを見る（料率の表を DB にも二重に持たないため）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.member_payroll_profiles
  add column if not exists health_prefecture text;

alter table public.member_payroll_profiles
  drop constraint if exists member_payroll_profiles_health_prefecture_format;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_health_prefecture_format
  check (health_prefecture is null or health_prefecture ~ '^[a-z]{2,12}$');

comment on column public.member_payroll_profiles.health_prefecture is
  '協会けんぽの都道府県（この人が加入している事業所の所在地。住所ではない）。null なら会社設定の都道府県（033）。';

-- ═══════════════════════════════════════════════════════════════════════
-- 034_number_on_approval.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 034. 番号は下書きのあいだは付けず、承認（送信）するときに付ける
--
-- 【利用者の指示 2026-10-25】
--   「ミスで作成しても番号を消去できない」「下書き段階であれば番号も削除したい」
--
-- 【法律の決まりではない】
--   請求書番号はインボイス制度の記載事項ではなく、連番・欠番の決まりもない。給与明細の番号も同じ。
--   守るべきは「発行（送信）したものを消さない・書き換えない」こと（電子帳簿保存法）。
--   これまで作成した時点で採番していたため、作りかけを破棄すると欠番になっていた。
--
-- 【変えること】
--   - 請求書: 作成・修正では番号を付けない。承認者が送信・予約するとき（PDF を作る直前）に
--     app.assign_invoice_number で付ける。一度付いた番号は変わらない（修正で承認が外れても据え置き）
--   - 給与明細: 同じく、送るとき（PDF を作る直前）に app.assign_payslip_number で付ける
--   - 番号の無い作りかけを破棄すると、番号を使っていないので欠番にならない（画面では「削除」）
--   - 承認・送信中・送信済みは必ず番号を持つ（CHECK）。付いた番号は書き換えられない（トリガ）
--   - すでに番号の付いている作りかけは、そのまま（番号を外すと別の番号と取り違えるため）
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 番号を空にできるようにし、送る段階では必ず持たせる
-- -----------------------------------------------------------------------------

alter table public.invoices alter column invoice_number drop not null;
alter table public.invoices alter column sequence_number drop not null;

alter table public.invoices drop constraint if exists invoices_number_when_issued;
alter table public.invoices
  add constraint invoices_number_when_issued check (
    (invoice_number is null) = (sequence_number is null)
    and (invoice_number is not null or status in ('draft', 'pending_approval', 'discarded'))
  );

alter table public.payslips alter column slip_number drop not null;
alter table public.payslips alter column sequence_number drop not null;

alter table public.payslips drop constraint if exists payslips_number_when_issued;
alter table public.payslips
  add constraint payslips_number_when_issued check (
    (slip_number is null) = (sequence_number is null)
    and (slip_number is not null or status in ('draft', 'pending_approval', 'discarded'))
  );

comment on column public.invoices.invoice_number is
  '請求書番号。承認者が送信・予約するときに付ける（034）。作りかけ（送信待ち）は空のことがある。一度付いたら変わらない。';
comment on column public.payslips.slip_number is
  '明細番号。送るときに付ける（034）。作りかけは空のことがある。一度付いたら変わらない。';

-- 付いた番号は書き換えも、空に戻すこともできない
create or replace function app.guard_document_number()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'invoices' then
    if old.invoice_number is not null
       and (new.invoice_number is distinct from old.invoice_number
            or new.sequence_number is distinct from old.sequence_number
            or new.issue_year is distinct from old.issue_year) then
      raise exception 'invoice number % cannot be changed once assigned', old.invoice_number
        using errcode = 'restrict_violation';
    end if;
  else
    if old.slip_number is not null
       and (new.slip_number is distinct from old.slip_number
            or new.sequence_number is distinct from old.sequence_number
            or new.issue_year is distinct from old.issue_year) then
      raise exception 'payslip number % cannot be changed once assigned', old.slip_number
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists invoices_guard_number on public.invoices;
create trigger invoices_guard_number
  before update on public.invoices
  for each row execute function app.guard_document_number();

drop trigger if exists payslips_guard_number on public.payslips;
create trigger payslips_guard_number
  before update on public.payslips
  for each row execute function app.guard_document_number();

comment on function app.next_invoice_sequence is
  '連番を 1 つ払い出す。承認（送信）するときに呼ぶ（034）。払い出した番号は、送信後に破棄しても欠番にせず破棄済みとして残す。';

-- -----------------------------------------------------------------------------
-- 2. 作成・修正（番号を付けない版に置き換え）
-- -----------------------------------------------------------------------------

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

  -- ── 新規：番号はまだ付けない（承認するときに付ける。034） ──────────
  if target_invoice_id is null then
    if target_bank_account_id is null then
      select * into bank from public.bank_accounts
       where organization_id = p.organization_id and deleted_at is null
       order by is_default desc, sort_order, created_at
       limit 1;
    end if;
    bank_id   := bank.id;
    bank_json := app.bank_snapshot(bank);

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, bank_account_id, bank_snapshot,
      recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, null, null, extract(year from target_issue_date)::integer,
      p.id, snapshot, bank_id, bank_json,
      default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号（付いていれば）は据え置き、承認・予約・PDF は取り消す ─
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
           issue_year       = case when inv.invoice_number is null
                                   then extract(year from target_issue_date)::integer
                                   else inv.issue_year end,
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
  '請求書を作成・修正する。金額は明細から DB が計算する。番号は付けない（承認するときに assign_invoice_number で付ける。034）。振込先は保存時点の内容を凍結する。';

create or replace function app.save_payslip(
  target_payslip_id uuid,
  target_member_id  uuid,
  target_kind       text,
  target_year       integer,
  target_month      integer,
  target_pay_date   date,
  target_note       text,
  target_items      jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  gross       bigint := 0;
  deduction   bigint := 0;
  prefix      text;
  seq         integer;
  number_     text;
  new_id      uuid;
  created     boolean := false;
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

  if target_kind not in ('salary', 'contract') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if section_ = 'earning' then gross := gross + amount_;
    else deduction := deduction + amount_;
    end if;
  end loop;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id       = target_member_id,
           kind            = kind_,
           year            = target_year,
           month           = target_month,
           issue_year      = case when slip.slip_number is null then target_year else slip.issue_year end,
           pay_date        = target_pay_date,
           recipient_snapshot = jsonb_build_object(
             'name', coalesce(m.display_name, m.invited_email),
             'email', m.invited_email,
             'employee_code', m.employee_code
           ),
           gross_total     = gross,
           deduction_total = deduction,
           net_total       = gross - deduction,
           note            = nullif(btrim(coalesce(target_note, '')), ''),
           recipients      = case when array_length(slip.recipients, 1) is null
                                  then array[m.invited_email] else slip.recipients end,
           status          = 'pending_approval',
           updated_by      = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る（番号はまだ付けない。送るときに付ける。034） ──────
    created := true;
    number_ := null;

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total, note, recipients,
      status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      null, null, target_year,
      jsonb_build_object(
        'name', coalesce(m.display_name, m.invited_email),
        'email', m.invited_email,
        'employee_code', m.employee_code
      ),
      gross, deduction, gross - deduction,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction
  );
end;
$$;

comment on function app.save_payslip is
  '給与明細／支払明細書を保存する（admin 以上）。合計は行から計算し、引数では受け取らない。番号は付けない（送るときに assign_payslip_number で付ける。034）。';

-- -----------------------------------------------------------------------------
-- 3. 番号を付ける（承認者が送信・予約するとき。PDF を作る直前に呼ぶ）
--   すでに付いていればその番号を返す（何度呼んでも 1 つしか使わない）。
-- -----------------------------------------------------------------------------

create or replace function app.assign_invoice_number(target_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  prefix     text;
  year_      integer;
  seq        integer;
  number_    text;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  -- 番号を付けるのは送信・予約の承認と同じ人（admin 以上）
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.invoice_number is not null then
    return jsonb_build_object('ok', true, 'invoice_number', inv.invoice_number, 'assigned', false);
  end if;

  if inv.status not in ('draft', 'pending_approval') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', inv.status);
  end if;

  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = inv.organization_id and key = 'invoice_number_prefix'), 'INV')
    into prefix;
  if prefix !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_prefix');
  end if;

  year_ := extract(year from inv.issue_date)::integer;
  seq := app.next_invoice_sequence(inv.organization_id, year_);
  number_ := prefix || '-' || year_ || '-' || lpad(seq::text, 4, '0');

  update public.invoices
     set invoice_number  = number_,
         sequence_number = seq,
         issue_year      = year_,
         updated_by      = auth.uid()
   where id = inv.id;

  return jsonb_build_object('ok', true, 'invoice_number', number_, 'assigned', true);
end;
$$;

comment on function app.assign_invoice_number is
  '請求書に番号を付ける（034）。admin 以上。付いていればその番号を返す。送信・予約の PDF を作る直前に呼ぶ。';

create or replace function public.assign_invoice_number(target_invoice_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.assign_invoice_number(target_invoice_id);
$$;

revoke execute on function app.assign_invoice_number(uuid) from public, anon;
revoke execute on function public.assign_invoice_number(uuid) from public, anon;
grant execute on function app.assign_invoice_number(uuid) to authenticated;
grant execute on function public.assign_invoice_number(uuid) to authenticated;

create or replace function app.assign_payslip_number(target_payslip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  prefix     text;
  seq        integer;
  number_    text;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.slip_number is not null then
    return jsonb_build_object('ok', true, 'slip_number', slip.slip_number, 'assigned', false);
  end if;

  if slip.status not in ('draft', 'pending_approval') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', slip.status::text);
  end if;

  select coalesce(value #>> '{}', 'PAY') into prefix
    from public.organization_settings
   where organization_id = slip.organization_id and key = 'payslip_number_prefix';
  prefix := coalesce(nullif(btrim(coalesce(prefix, '')), ''), 'PAY');

  seq := app.next_invoice_sequence(slip.organization_id, slip.year, 'payslip');
  number_ := prefix || '-' || slip.year::text || '-' || lpad(seq::text, 4, '0');

  update public.payslips
     set slip_number     = number_,
         sequence_number = seq,
         issue_year      = slip.year,
         updated_by      = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'slip_number', number_, 'assigned', true);
end;
$$;

comment on function app.assign_payslip_number is
  '給与明細に番号を付ける（034）。admin 以上。付いていればその番号を返す。送る PDF を作る直前に呼ぶ。';

create or replace function public.assign_payslip_number(target_payslip_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.assign_payslip_number(target_payslip_id);
$$;

revoke execute on function app.assign_payslip_number(uuid) from public, anon;
revoke execute on function public.assign_payslip_number(uuid) from public, anon;
grant execute on function app.assign_payslip_number(uuid) to authenticated;
grant execute on function public.assign_payslip_number(uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 035_payroll_profile_stage1.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 035. 給与計算 段階 1: 人ごとの情報を足す（ADR 0018 の追記）
--
-- 【利用者の指示 2026-10-23・10-25】
--   「完璧に自動算出するに最善の策を。雇用形態や控除など全パターンを加味して」→ 段階 1〜3 を進める。
--   段階 1 は、人ごとの情報と、その月に保険料・税がかかるかの自動判定。
--
-- 【足すもの】（member_payroll_profiles。admin 以上だけが読み書きできる RLS はそのまま）
--   is_officer               役員（雇用保険がかからない）
--   non_resident             非居住者（所得税 20.42%）
--   commute_*                通勤の方法・片道距離・運賃等・駐車場（通勤手当の非課税限度額を出す）
--   social_acquired_on / social_lost_on   社会保険の資格取得日・喪失日（退職日の翌日）
--   standard_history         標準報酬月額の履歴 [{"from":"2026-09","amount":300000,"reason":"regular"}, …]
--   leaves                   産前産後休業・育児休業 [{"kind":"childcare","startsOn":"…","endsOn":"…"|null}, …]
--   resident_tax_table       住民税の 12 か月分 {"2026":[6月,7月,…,翌5月], …}
--
--   履歴・休業・住民税は 1 人あたり数件〜十数件なので、表を分けず jsonb で持つ。
--   中身の形はアプリ（zod）で確かめ、DB では配列・オブジェクトであることだけを確かめる。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.member_payroll_profiles
  add column if not exists is_officer              boolean not null default false,
  add column if not exists non_resident            boolean not null default false,
  add column if not exists commute_method          text    not null default 'unset',
  add column if not exists commute_distance_km     numeric(5, 1),
  add column if not exists commute_transit_monthly integer not null default 0,
  add column if not exists commute_parking_monthly integer not null default 0,
  add column if not exists social_acquired_on      date,
  add column if not exists social_lost_on          date,
  add column if not exists standard_history        jsonb   not null default '[]'::jsonb,
  add column if not exists leaves                  jsonb   not null default '[]'::jsonb,
  add column if not exists resident_tax_table      jsonb   not null default '{}'::jsonb;

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_stage1_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_stage1_valid check (
    commute_method in ('unset', 'transit', 'vehicle', 'both')
    and (commute_distance_km is null or commute_distance_km between 0 and 999)
    and commute_transit_monthly between 0 and 10000000
    and commute_parking_monthly between 0 and 10000000
    and (social_lost_on is null or social_acquired_on is null or social_lost_on >= social_acquired_on)
    and jsonb_typeof(standard_history) = 'array'
    and jsonb_typeof(leaves) = 'array'
    and jsonb_typeof(resident_tax_table) = 'object'
  );

comment on column public.member_payroll_profiles.standard_history is
  '標準報酬月額の履歴（035）。[{"from":"YYYY-MM","amount":円,"reason":"acquisition|regular|change|other"}]。保険料の対象月に効いている値を使う。';
comment on column public.member_payroll_profiles.leaves is
  '産前産後休業・育児休業（035）。[{"kind":"maternity|childcare","startsOn":"YYYY-MM-DD","endsOn":"YYYY-MM-DD"|null}]。社会保険料の免除に使う。';
comment on column public.member_payroll_profiles.resident_tax_table is
  '住民税の 12 か月分（035）。{"年度":[6月,…,翌5月]}。無い年度は resident_tax_june / resident_tax_monthly を使う。';
comment on column public.member_payroll_profiles.social_lost_on is
  '社会保険の資格喪失日（退職日の翌日。035）。この日の月以後は社会保険料がかからない。';

-- ═══════════════════════════════════════════════════════════════════════
-- 036_payslip_formats_and_bonus.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 036. 給与明細・賞与明細・支払明細書を別の書式に（ADR 0021）
--
-- 【利用者の指示 2026-10-25】
--   「給与明細が支払明細になっている。全くの別物なのでフォーマット変更必須」
--   「賞与はオプションにして固定給とは分けて」
--   業務委託の支払明細書は「消費税を分けて載せる（インボイス制度の支払通知書）」、
--   給与明細は「勤怠の欄を載せる」を利用者が選んだ。
--
-- 【足すもの】
--   payslip_kind に 'bonus'（賞与明細書）。会社設定 payroll_bonus_enabled が true の会社だけ作れる
--   payslips.attendance            勤怠（給与明細だけ）。{"work_days": 20, "overtime_hours": 12.5, …}
--   payslips.taxable_total         税の対象の支給の合計
--                                    給与・賞与: 所得税の対象（非課税の通勤手当などを除く）
--                                    業務委託: 消費税・源泉徴収の対象（税抜の報酬。立替経費を除く）
--   payslips.consumption_tax_rate  業務委託の消費税率（10 / 8。載せないなら null）
--   payslips.consumption_tax       消費税額（税抜の報酬の合計 × 税率。端数は請求書と同じ tax_round）
--   payslip_items.taxable          その行が税の対象か（上の taxable_total の内訳）
--   member_payroll_profiles.employment_type     雇用（employee）か業務委託（contractor）か
--   member_payroll_profiles.registration_number 業務委託の方の適格請求書発行事業者の登録番号（T＋13 桁）
--   member_payroll_profiles.trade_name          業務委託の方の屋号
--
-- 【1 人 1 月 1 枚の例外】
--   賞与は毎月の給与と同じ月に払うことがあるため、賞与だけは別に 1 枚持てる。
--   一意の条件に「賞与かどうか」を足す。'bonus' はこの migration で足した値で、
--   同じトランザクションの中では使えない（PostgreSQL の決まり）ため、
--   「給与でも業務委託でもない」と書く（kind not in ('salary', 'contract')）。
--
-- 【金額は DB が計算する】（025 から変えない）
--   消費税も DB が税抜の報酬の行から計算する。支給の合計 = 行の合計 + 消費税。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter type app.payslip_kind add value if not exists 'bonus';

comment on type app.payslip_kind is
  'salary = 給与明細書（雇用）、bonus = 賞与明細書（雇用・会社設定でオンにした会社だけ。036）、contract = 支払明細書（業務委託）。書式が違う（ADR 0021）。';


-- -----------------------------------------------------------------------------
-- 1. 列を足す
-- -----------------------------------------------------------------------------

alter table public.payslips
  add column if not exists attendance           jsonb    not null default '{}'::jsonb,
  add column if not exists taxable_total        bigint   not null default 0,
  add column if not exists consumption_tax_rate smallint,
  add column if not exists consumption_tax      bigint   not null default 0;

alter table public.payslips drop constraint if exists payslips_format_valid;
alter table public.payslips
  add constraint payslips_format_valid check (
    jsonb_typeof(attendance) = 'object'
    and taxable_total >= 0
    and consumption_tax >= 0
    and (consumption_tax_rate is null or consumption_tax_rate in (8, 10))
    and (consumption_tax_rate is not null or consumption_tax = 0)
  );

comment on column public.payslips.attendance is
  '勤怠（給与明細書だけ。036）。{"work_days":出勤日数,"absence_days":欠勤日数,"paid_leave_days":有給休暇,"work_hours":労働時間,"overtime_hours":残業時間,"late_night_hours":深夜労働,"holiday_hours":休日労働}。';
comment on column public.payslips.taxable_total is
  '税の対象の支給の合計（036）。給与・賞与は所得税の対象、業務委託は消費税・源泉徴収の対象（税抜の報酬）。';
comment on column public.payslips.consumption_tax is
  '業務委託の消費税額（036）。税抜の報酬の合計 × 税率を、請求書と同じ端数処理（tax_round）で 1 回だけ計算する。';

alter table public.payslip_items
  add column if not exists taxable boolean not null default true;

comment on column public.payslip_items.taxable is
  '税の対象の行か（036）。給与・賞与: 所得税の対象（非課税の通勤手当などは false）。業務委託: 消費税・源泉徴収の対象（立替経費は false）。控除の行は常に true。';

alter table public.member_payroll_profiles
  add column if not exists employment_type     text,
  add column if not exists registration_number text,
  add column if not exists trade_name          text;

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_format_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_format_valid check (
    (employment_type is null or employment_type in ('employee', 'contractor'))
    and (registration_number is null or registration_number ~ '^T[0-9]{13}$')
    and (trade_name is null or (btrim(trade_name) <> '' and char_length(trade_name) <= 100))
  );

comment on column public.member_payroll_profiles.employment_type is
  '雇用（employee）か業務委託（contractor）か（036）。明細の種類（給与明細書・賞与明細書／支払明細書）を決める。';
comment on column public.member_payroll_profiles.registration_number is
  '業務委託の方の適格請求書発行事業者の登録番号（T＋13 桁。036）。支払明細書に載せる。';


-- -----------------------------------------------------------------------------
-- 2. 1 人 1 月 1 枚（賞与だけは別に 1 枚）
-- -----------------------------------------------------------------------------

drop index if exists public.payslips_member_month_unique;
create unique index payslips_member_month_unique
  on public.payslips (organization_id, member_id, year, month, (kind not in ('salary', 'contract')))
  where status <> 'discarded';


-- -----------------------------------------------------------------------------
-- 3. 送信済みは変更できない（足した列も守る）
-- -----------------------------------------------------------------------------

create or replace function app.guard_payslip_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- 送信済みから動かせるのは「破棄」だけ。
  -- 誤った明細を直す唯一の方法が破棄 → 作り直しなので、ここだけ通す。
  if old.status = 'sent' and new.status <> 'discarded' then
    if new.member_id            is distinct from old.member_id
    or new.kind                 is distinct from old.kind
    or new.year                 is distinct from old.year
    or new.month                is distinct from old.month
    or new.pay_date             is distinct from old.pay_date
    or new.slip_number          is distinct from old.slip_number
    or new.recipient_snapshot   is distinct from old.recipient_snapshot
    or new.gross_total          is distinct from old.gross_total
    or new.deduction_total      is distinct from old.deduction_total
    or new.net_total            is distinct from old.net_total
    or new.attendance           is distinct from old.attendance
    or new.taxable_total        is distinct from old.taxable_total
    or new.consumption_tax_rate is distinct from old.consumption_tax_rate
    or new.consumption_tax      is distinct from old.consumption_tax
    or new.pdf_file_id          is distinct from old.pdf_file_id
    or new.status               is distinct from old.status then
      raise exception
        'payslip % has been sent and cannot be modified; discard it and issue a new one instead',
        old.slip_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 破棄したものを戻すと、番号を使い回したのと同じことになる
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'payslip % has been discarded and cannot be reactivated', old.slip_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;


-- -----------------------------------------------------------------------------
-- 4. 保存（引数に勤怠と消費税率を足すため、古い形を消して作り直す）
-- -----------------------------------------------------------------------------

drop function if exists public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb);
drop function if exists app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb);

create or replace function app.save_payslip(
  target_payslip_id uuid,
  target_member_id  uuid,
  target_kind       text,
  target_year       integer,
  target_month      integer,
  target_pay_date   date,
  target_note       text,
  target_items      jsonb,
  target_attendance jsonb   default '{}'::jsonb,
  target_tax_rate   integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  taxable_    boolean;
  earnings    bigint := 0;
  taxable_sum bigint := 0;
  deduction   bigint := 0;
  ctax        bigint := 0;
  gross       bigint := 0;
  rounding    text;
  attendance_ jsonb;
  att_key     text;
  att_value   jsonb;
  reg_number  text;
  trade       text;
  snapshot    jsonb;
  number_     text;
  new_id      uuid;
  created     boolean := false;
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

  if target_kind not in ('salary', 'contract', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  -- 賞与は会社設定でオンにした会社だけ（オプション）
  if target_kind = 'bonus' and coalesce((
       select value #>> '{}' from public.organization_settings
        where organization_id = org and key = 'payroll_bonus_enabled'), 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'reason', 'bonus_disabled');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  -- 勤怠は給与明細書だけ。決まった項目に 0〜999.9 の数だけ
  attendance_ := coalesce(target_attendance, '{}'::jsonb);
  if jsonb_typeof(attendance_) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  if target_kind <> 'salary' and attendance_ <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  for att_key, att_value in select * from jsonb_each(attendance_) loop
    if att_key not in ('work_days', 'absence_days', 'paid_leave_days', 'work_hours',
                       'overtime_hours', 'late_night_hours', 'holiday_hours')
       or jsonb_typeof(att_value) <> 'number'
       or (att_value #>> '{}')::numeric < 0
       or (att_value #>> '{}')::numeric > 999.9
       or (att_value #>> '{}')::numeric <> round((att_value #>> '{}')::numeric, 2) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
    end if;
  end loop;

  -- 消費税率は業務委託だけ（10 / 8。載せないなら null）
  if target_tax_rate is not null and (target_kind <> 'contract' or target_tax_rate not in (8, 10)) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_tax_rate');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if item ? 'taxable' and jsonb_typeof(item -> 'taxable') <> 'boolean' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    taxable_ := coalesce((item ->> 'taxable')::boolean, true);

    if section_ = 'earning' then
      earnings := earnings + amount_;
      if taxable_ then taxable_sum := taxable_sum + amount_; end if;
    else
      deduction := deduction + amount_;
    end if;
  end loop;

  -- 業務委託の消費税（税抜の報酬の合計に 1 回だけ。端数は請求書と同じ）
  if target_tax_rate is not null then
    select coalesce((select value #>> '{}' from public.organization_settings
                      where organization_id = org and key = 'tax_round'), 'round')
      into rounding;
    if rounding not in ('ceil', 'floor', 'round') then
      rounding := 'round';
    end if;
    ctax := app.round_div(taxable_sum * target_tax_rate, 100, rounding);
  end if;
  gross := earnings + ctax;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- 宛名（業務委託は屋号と登録番号も）。渡した時点の内容を凍結する
  if target_kind = 'contract' then
    select p.registration_number, p.trade_name into reg_number, trade
      from public.member_payroll_profiles p
     where p.organization_id = org and p.member_id = target_member_id;
  end if;
  snapshot := jsonb_build_object(
    'name', coalesce(m.display_name, m.invited_email),
    'email', m.invited_email,
    'employee_code', m.employee_code
  );
  if reg_number is not null then snapshot := snapshot || jsonb_build_object('registration_number', reg_number); end if;
  if trade is not null then snapshot := snapshot || jsonb_build_object('trade_name', trade); end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id            = target_member_id,
           kind                 = kind_,
           year                 = target_year,
           month                = target_month,
           issue_year           = case when slip.slip_number is null then target_year else slip.issue_year end,
           pay_date             = target_pay_date,
           recipient_snapshot   = snapshot,
           gross_total          = gross,
           deduction_total      = deduction,
           net_total            = gross - deduction,
           attendance           = attendance_,
           taxable_total        = taxable_sum,
           consumption_tax_rate = target_tax_rate,
           consumption_tax      = ctax,
           note                 = nullif(btrim(coalesce(target_note, '')), ''),
           recipients           = case when array_length(slip.recipients, 1) is null
                                       then array[m.invited_email] else slip.recipients end,
           status               = 'pending_approval',
           updated_by           = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る（番号はまだ付けない。送るときに付ける。034） ──────
    created := true;
    number_ := null;

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total,
      attendance, taxable_total, consumption_tax_rate, consumption_tax,
      note, recipients, status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      null, null, target_year, snapshot,
      gross, deduction, gross - deduction,
      attendance_, taxable_sum, target_tax_rate, ctax,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint,
      case when item ->> 'section' = 'earning' then coalesce((item ->> 'taxable')::boolean, true) else true end
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction,
    'consumption_tax', ctax
  );
end;
$$;

comment on function app.save_payslip is
  '給与明細書・賞与明細書・支払明細書を保存する（admin 以上）。合計と業務委託の消費税は行から計算し、引数では受け取らない。番号は付けない（送るときに assign_payslip_number で付ける。034）。勤怠は給与明細書だけ、消費税率は業務委託だけ（036）。';

create or replace function public.save_payslip(
  target_payslip_id uuid, target_member_id uuid, target_kind text,
  target_year integer, target_month integer, target_pay_date date,
  target_note text, target_items jsonb,
  target_attendance jsonb default '{}'::jsonb, target_tax_rate integer default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_payslip(target_payslip_id, target_member_id, target_kind,
                          target_year, target_month, target_pay_date, target_note, target_items,
                          target_attendance, target_tax_rate);
$$;

revoke execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  from public, anon;
revoke execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  from public, anon;
grant execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  to authenticated;
grant execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb, jsonb, integer)
  to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 037_payslip_without_number.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 037. 給与明細・支払明細書に番号を付けない（ADR 0021 追記）
--
-- 【利用者の指示 2026-10-25】
--   「なぜ番号をつけるのですか？不要なものは消去してください。人ごとで管理するので管理も楽です」
--   給与の支払明細書・仕入明細書の記載事項に番号は無い（所得税法 231 条・同施行規則 100 条、消費税法 30 条 9 項）。
--   明細は「誰の・何月の・どの種類か」で見分けられる（1 人 1 月 1 枚。賞与は別に 1 枚）。
--
-- 【変えること】
--   - 送信済み・承認済みでも番号を持たなくてよい（034 の payslips_number_when_issued を外す）
--   - アプリは送るときに番号を付けなくなる（assign_payslip_number を呼ばない）
--   - すでに付いた番号は消さない（送った PDF に載っていることがあるため。表示はしない）
--   - assign_payslip_number は残す（新しいアプリへ切り替わるまでの間、古いアプリが呼んでも動くように）
--
-- 【送ったものを消さない決まりは変えない】
--   送信済みは変更できず、破棄しても「破棄」として残る（電子帳簿保存法の考え方。025）。
--   作りかけ（一度も送っていない）を破棄したものは、画面では「削除」と呼び、一覧に出さない（034 と同じ）。
--   その見分けは、番号の有無ではなく「送ったことがあるか（sent_at）」で行う。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.payslips drop constraint if exists payslips_number_when_issued;
alter table public.payslips drop constraint if exists payslips_number_pair;
alter table public.payslips
  add constraint payslips_number_pair check ((slip_number is null) = (sequence_number is null));

comment on column public.payslips.slip_number is
  '明細番号（034〜036 の間に送った明細だけが持つ）。037 から付けない。明細は人・月・種類で見分ける。';

-- ═══════════════════════════════════════════════════════════════════════
-- 038_payslip_correction.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 038. 送った給与明細・賞与明細を直して送り直す（訂正版。ADR 0022）
--
-- 【利用者の指示 2026-10-25】
--   「送信した明細を給与明細のみ再編集、再送信できるようにして欲しいです」
--   これまでは「破棄して、空から作り直す」しかなく、手間がかかり、本人には「破棄」と見えていた。
--
-- 【送ったものは書き換えない（025 の決まりは変えない）】
--   送った明細そのものを書き換えると、本人の手元の PDF と会社に残る内容がずれ、
--   「いつ・何を渡したか」が分からなくなる。
--   そこで、送った明細を写した「訂正版」を新しく作り、それを直して送る。
--     - 元の明細  … 送ったまま残す。superseded_by に訂正版を指す
--     - 訂正版    … corrects_payslip_id に元の明細を指す。普通の明細と同じく直して送る
--   訂正版を送るまでは、本人には元の明細だけが見える（027 のとおり、送ったものだけ見える）。
--   訂正版を送ると、元の明細に superseded_at が入り、「訂正前」として残る。
--
-- 【給与明細書・賞与明細書だけ】
--   支払明細書（業務委託）は、インボイス制度の仕入明細書を兼ねる。
--   相手の確認を受けて使う書類なので、これまでどおり「破棄して作り直す」にする。
--
-- 【1 人 1 月 1 枚の決まり】
--   「いまの明細」は superseded_by が空のもの。訂正中は訂正版が「いまの明細」になる。
--   一意インデックスもそれに合わせる。訂正版は元と同じ人・同じ月・同じ種類から動かせない。
--
-- 何度流しても同じ結果になるように書く（SQL Editor は文ごとに実行するため。docs/handover.md 2-3）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 列
-- -----------------------------------------------------------------------------

alter table public.payslips add column if not exists corrects_payslip_id uuid;
alter table public.payslips add column if not exists superseded_by uuid;
alter table public.payslips add column if not exists superseded_at timestamptz;

-- 訂正版を作るときは「元に訂正版を書く → 訂正版を入れる」の順になるので、外部キーは確定時に確かめる
alter table public.payslips drop constraint if exists payslips_corrects_fk;
alter table public.payslips
  add constraint payslips_corrects_fk foreign key (corrects_payslip_id)
  references public.payslips (id) deferrable initially deferred;
alter table public.payslips drop constraint if exists payslips_superseded_by_fk;
alter table public.payslips
  add constraint payslips_superseded_by_fk foreign key (superseded_by)
  references public.payslips (id) deferrable initially deferred;

-- 訂正前になった日時は、訂正版を指しているときだけ持つ
alter table public.payslips drop constraint if exists payslips_superseded_valid;
alter table public.payslips
  add constraint payslips_superseded_valid check (superseded_at is null or superseded_by is not null);

comment on column public.payslips.corrects_payslip_id is
  '訂正版のとき、元の明細（038）。元と同じ人・月・種類から動かせない。';
comment on column public.payslips.superseded_by is
  '訂正版を作ったとき、その訂正版（038）。入っている明細は「いまの明細」ではない。';
comment on column public.payslips.superseded_at is
  '訂正版を本人に送った日時（038）。入っていれば「訂正前」。';

-- -----------------------------------------------------------------------------
-- 2. 1 人 1 月 1 枚は「いまの明細」で数える
-- -----------------------------------------------------------------------------

drop index if exists public.payslips_member_month_unique;
create unique index payslips_member_month_unique
  on public.payslips (organization_id, member_id, year, month, (kind not in ('salary', 'contract')))
  where status <> 'discarded' and superseded_by is null;

-- 1 つの明細に、同時に 2 つの訂正版は作らない
create unique index if not exists payslips_one_correction
  on public.payslips (corrects_payslip_id)
  where corrects_payslip_id is not null and status <> 'discarded';

-- -----------------------------------------------------------------------------
-- 3. 送信済みは変更できない（訂正版は人・月・種類を動かせない）
-- -----------------------------------------------------------------------------

create or replace function app.guard_payslip_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- 送信済みから動かせるのは「破棄」と、訂正版とのつながり（superseded_by / superseded_at）だけ。
  if old.status = 'sent' and new.status <> 'discarded' then
    if new.member_id            is distinct from old.member_id
    or new.kind                 is distinct from old.kind
    or new.year                 is distinct from old.year
    or new.month                is distinct from old.month
    or new.pay_date             is distinct from old.pay_date
    or new.slip_number          is distinct from old.slip_number
    or new.recipient_snapshot   is distinct from old.recipient_snapshot
    or new.gross_total          is distinct from old.gross_total
    or new.deduction_total      is distinct from old.deduction_total
    or new.net_total            is distinct from old.net_total
    or new.attendance           is distinct from old.attendance
    or new.taxable_total        is distinct from old.taxable_total
    or new.consumption_tax_rate is distinct from old.consumption_tax_rate
    or new.consumption_tax      is distinct from old.consumption_tax
    or new.pdf_file_id          is distinct from old.pdf_file_id
    or new.corrects_payslip_id  is distinct from old.corrects_payslip_id
    or new.status               is distinct from old.status then
      raise exception
        'payslip % has been sent and cannot be modified; make a correction instead',
        old.id
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 訂正版は、元の明細と同じ人・同じ月・同じ種類のまま
  if old.corrects_payslip_id is not null
     and (new.member_id is distinct from old.member_id
          or new.kind  is distinct from old.kind
          or new.year  is distinct from old.year
          or new.month is distinct from old.month
          or new.corrects_payslip_id is distinct from old.corrects_payslip_id) then
    raise exception 'a correction keeps the member, kind and month of the original payslip'
      using errcode = 'restrict_violation';
  end if;

  -- 破棄したものを戻すと、送った記録が崩れる
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'payslip % has been discarded and cannot be reactivated', old.id
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. 訂正版を送った・破棄したときに、元の明細へ書き戻す
-- -----------------------------------------------------------------------------

create or replace function app.sync_payslip_correction()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.corrects_payslip_id is null then
    return null;
  end if;

  -- 訂正版を送った → 元の明細は「訂正前」
  if new.status = 'sent' and old.status is distinct from 'sent' then
    update public.payslips
       set superseded_at = coalesce(new.sent_at, now())
     where id = new.corrects_payslip_id
       and superseded_by = new.id;
  end if;

  -- 訂正版を破棄した → 元の明細が「いまの明細」に戻る（訂正をやめた）
  if new.status = 'discarded' and old.status is distinct from 'discarded' then
    update public.payslips
       set superseded_by = null,
           superseded_at = null
     where id = new.corrects_payslip_id
       and superseded_by = new.id;
  end if;

  return null;
end;
$$;

drop trigger if exists payslips_sync_correction on public.payslips;
create trigger payslips_sync_correction
  after update of status on public.payslips
  for each row execute function app.sync_payslip_correction();

-- -----------------------------------------------------------------------------
-- 5. 訂正版を作る（admin 以上）
-- -----------------------------------------------------------------------------

create or replace function app.start_payslip_correction(target_payslip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  new_id     uuid := gen_random_uuid();
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 給与明細書・賞与明細書だけ（支払明細書は破棄して作り直す）
  if slip.kind not in ('salary', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable_kind');
  end if;
  if slip.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable',
                              'current_status', slip.status::text);
  end if;
  -- すでに訂正版がある（作りかけ・送信済みのどちらでも）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_corrected',
                              'payslip_id', slip.superseded_by);
  end if;

  -- 先に元の明細を「いまの明細」から外す（1 人 1 月 1 枚の一意インデックスのため）
  update public.payslips set superseded_by = new_id, updated_by = auth.uid() where id = slip.id;

  insert into public.payslips (
    organization_id, id, member_id, kind, year, month, pay_date,
    slip_number, sequence_number, issue_year, recipient_snapshot,
    gross_total, deduction_total, net_total,
    attendance, taxable_total, consumption_tax_rate, consumption_tax,
    note, recipients, status, corrects_payslip_id, created_by, updated_by
  ) values (
    slip.organization_id, new_id, slip.member_id, slip.kind, slip.year, slip.month, slip.pay_date,
    null, null, slip.year, slip.recipient_snapshot,
    slip.gross_total, slip.deduction_total, slip.net_total,
    slip.attendance, slip.taxable_total, slip.consumption_tax_rate, slip.consumption_tax,
    slip.note, slip.recipients, 'pending_approval', slip.id, auth.uid(), auth.uid()
  );

  insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable)
  select organization_id, new_id, line_no, section, name, amount, taxable
    from public.payslip_items
   where payslip_id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', new_id, 'original_id', slip.id);
end;
$$;

comment on function app.start_payslip_correction is
  '送った給与明細書・賞与明細書を写して訂正版（送信待ち）を作る（admin 以上。038）。元の明細は書き換えない。';

-- -----------------------------------------------------------------------------
-- 6. 破棄（訂正中・訂正前の元の明細は破棄しない）
-- -----------------------------------------------------------------------------

create or replace function app.discard_payslip(
  target_payslip_id uuid,
  reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status in ('sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable',
                              'current_status', slip.status::text);
  end if;

  -- 訂正版がある元の明細は破棄しない（訂正版の方を直す・破棄する。038）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'has_correction',
                              'payslip_id', slip.superseded_by);
  end if;

  update public.payslips
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         updated_by     = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id,
                            'original_id', slip.corrects_payslip_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- public の入口
-- -----------------------------------------------------------------------------

create or replace function public.start_payslip_correction(target_payslip_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.start_payslip_correction(target_payslip_id);
$$;

revoke execute on function app.start_payslip_correction(uuid) from public, anon;
revoke execute on function public.start_payslip_correction(uuid) from public, anon;
grant execute on function app.start_payslip_correction(uuid) to authenticated;
grant execute on function public.start_payslip_correction(uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 039_invoice_without_number.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 039. 請求書に番号を付けない（ADR 0024）
--
-- 【利用者の指示 2026-10-26】
--   「請求書番号は削除」（給与明細と同じく、番号を付けない。037 と同じ考え方）
--   請求書番号はインボイス制度の記載事項ではない（消費税法 57 条の 4。記載事項は発行者・登録番号・
--   取引年月日・内容・税率ごとの金額と税額・宛名）。連番の決まりもない。
--   請求書は「どの取引先に・いつ・何の件で」で見分けられる（取引先・請求日・請求概要）。
--
-- 【変えること】
--   - 承認・送信中・送信済みでも番号を持たなくてよい（034 の invoices_number_when_issued を外す）
--   - アプリは送信・予約のときに番号を付けなくなる（assign_invoice_number を呼ばない）
--   - すでに付いた番号は消さない（取引先の手元の PDF に載っているため。画面では「以前の番号」として出す）
--   - assign_invoice_number は残す（新しいアプリへ切り替わるまでの間、古いアプリが呼んでも動くように）
--
-- 【送ったものを消さない決まりは変えない】
--   送信済みは変更できず、破棄しても「破棄」として残る（電子帳簿保存法の考え方。008）。
--   一度も送っていない作りかけを破棄したものは、画面では「削除」と呼び、一覧に出さない。
--   その見分けは、番号の有無ではなく「送ったことがあるか（sent_at）」で行う（037 の給与明細と同じ）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.invoices drop constraint if exists invoices_number_when_issued;
alter table public.invoices drop constraint if exists invoices_number_pair;
alter table public.invoices
  add constraint invoices_number_pair check ((invoice_number is null) = (sequence_number is null));

comment on column public.invoices.invoice_number is
  '請求書番号（034〜038 の間に送った請求書だけが持つ）。039 から付けない。請求書は取引先・請求日・請求概要で見分ける。';

-- ═══════════════════════════════════════════════════════════════════════
-- 040_payroll_year_end.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 040. 給与の年末調整・源泉徴収票・丙欄・帳簿（ADR 0026）
--
-- 【利用者の指示 2026-10-26】
--   「給与周りを終わらせてください。フリーウェイ給与計算と同等の機能を」
--   範囲: 年末調整と源泉徴収票、給与仕訳・住民税の納付一覧、丙欄・賃金台帳・源泉徴収簿。
--
-- 【1. member_payroll_profiles に足すもの】（admin 以上だけが読み書きできる RLS はそのまま）
--   withholding_column に 'hei'（丙欄 = 日雇い・2 か月以内の短期雇用）を足す
--   name_kana       フリガナ（源泉徴収票・給与支払報告書）
--   gender          性別（賃金台帳の記載事項。'male' / 'female'）
--   address         住所（源泉徴収票・支払調書。1 月 1 日の住所が給与支払報告書の提出先を決める）
--   hired_on        入社日（源泉徴収票の「中途就職」）
--   retired_on      退職日（源泉徴収票の「中途退職」・退職者の源泉徴収票）
--   resident_city   住民税の納付先の市区町村（特別徴収税額の決定通知書を出した市区町村）
--
--   マイナンバー（個人番号）は持たない。番号法の安全管理措置（アクセス制御・ログ・廃棄）を
--   この表の仕組みでは満たせないため、源泉徴収票などの番号の欄は空けて出し、提出の書類に手で書く
--   （ADR 0026）。
--
-- 【2. year_end_adjustments（年末調整。1 人 1 年 1 行）】
--   declaration  本人の申告内容（扶養控除等申告書・基礎控除申告書 兼 配偶者控除等申告書 兼
--                所得金額調整控除申告書・保険料控除申告書・住宅借入金等特別控除申告書の数字）。
--                項目が多く年ごとに変わるので jsonb で持ち、形はアプリ（zod）で確かめる。
--   result       確定したときの計算の結果（年税額・過不足など）。確定後に申告内容を直しても変わらない。
--   status       draft（入力中）/ finalized（確定）。確定を取り消すと draft に戻り、result は消す。
--   見られるのは admin 以上だけ（給与の設定と同じ）。DELETE は作らない。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 個人の給与の設定
-- -----------------------------------------------------------------------------

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_column_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_column_valid
    check (withholding_column in ('kou', 'otsu', 'hei'));

alter table public.member_payroll_profiles
  add column if not exists name_kana     text,
  add column if not exists gender        text,
  add column if not exists address       text,
  add column if not exists hired_on      date,
  add column if not exists retired_on    date,
  add column if not exists resident_city text;

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_year_end_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_year_end_valid check (
    (name_kana is null or (btrim(name_kana) <> '' and char_length(name_kana) <= 100))
    and (gender is null or gender in ('male', 'female'))
    and (address is null or (btrim(address) <> '' and char_length(address) <= 200))
    and (retired_on is null or hired_on is null or retired_on >= hired_on)
    and (resident_city is null or (btrim(resident_city) <> '' and char_length(resident_city) <= 50))
  );

comment on column public.member_payroll_profiles.withholding_column is
  '所得税の欄（kou = 甲欄、otsu = 乙欄、hei = 丙欄。hei は 040 から）。';
comment on column public.member_payroll_profiles.gender is
  '性別（賃金台帳の記載事項。040）。male / female。';
comment on column public.member_payroll_profiles.address is
  '住所（源泉徴収票・支払調書に載せる。040）。';
comment on column public.member_payroll_profiles.hired_on is
  '入社日（源泉徴収票の中途就職。040）。';
comment on column public.member_payroll_profiles.retired_on is
  '退職日（源泉徴収票の中途退職。040）。社会保険の資格喪失日（退職日の翌日）とは別に持つ。';
comment on column public.member_payroll_profiles.resident_city is
  '住民税（特別徴収）の納付先の市区町村（040）。納付一覧を市区町村ごとにまとめるのに使う。';

-- -----------------------------------------------------------------------------
-- 2. 年末調整
-- -----------------------------------------------------------------------------

create table if not exists public.year_end_adjustments (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id) on delete restrict,
  year            integer not null,

  declaration  jsonb not null default '{}'::jsonb,
  result       jsonb,
  status       text  not null default 'draft',
  finalized_at timestamptz,
  finalized_by uuid references public.users (id),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  unique (organization_id, member_id, year),

  constraint year_end_adjustments_valid check (
    year between 2020 and 2100
    and jsonb_typeof(declaration) = 'object'
    and (result is null or jsonb_typeof(result) = 'object')
    and status in ('draft', 'finalized')
    -- 確定しているときだけ、確定した日時と結果がある
    and ((status = 'finalized') = (finalized_at is not null and result is not null))
  )
);

comment on table public.year_end_adjustments is
  '年末調整（1 人 1 年 1 行。040・ADR 0026）。申告内容（declaration）と確定した計算の結果（result）。admin 以上だけが見られる。';

drop trigger if exists year_end_adjustments_set_updated_at on public.year_end_adjustments;
create trigger year_end_adjustments_set_updated_at
  before update on public.year_end_adjustments
  for each row execute function app.set_updated_at();

alter table public.year_end_adjustments enable row level security;
alter table public.year_end_adjustments force row level security;
revoke all on public.year_end_adjustments from anon, authenticated;
grant select, insert, update on public.year_end_adjustments to authenticated;

drop policy if exists year_end_adjustments_select on public.year_end_adjustments;
create policy year_end_adjustments_select on public.year_end_adjustments
  for select to authenticated
  using ((select app.has_role(organization_id, 'admin')));

-- メンバーが同じ会社の人であることも確かめる（他社のメンバーの行を作らせない）
drop policy if exists year_end_adjustments_insert on public.year_end_adjustments;
create policy year_end_adjustments_insert on public.year_end_adjustments
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.organization_members m
       where m.id = year_end_adjustments.member_id
         and m.organization_id = year_end_adjustments.organization_id
    )
  );

drop policy if exists year_end_adjustments_update on public.year_end_adjustments;
create policy year_end_adjustments_update on public.year_end_adjustments
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.organization_members m
       where m.id = year_end_adjustments.member_id
         and m.organization_id = year_end_adjustments.organization_id
    )
  );

create index if not exists year_end_adjustments_year_idx
  on public.year_end_adjustments (organization_id, year);

-- ═══════════════════════════════════════════════════════════════════════
-- 041_payroll_items_and_self_service.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 041. 明細の行の種類・社員による年末調整の申告・源泉徴収票の交付（ADR 0027）
--
-- 【利用者の指示 2026-10-27】（改善の提案への返事）
--   「全員分まとめてはそれで作成し、1 人だけ編集等も可能ですか？可能であれば実装して」
--   「（年末調整の申告は社員の入力と管理者の転記の）どちらも対応できるように」
--   「（行の種類で数える）も実装して」
--
-- 【1. payslip_items.category（行の種類）】
--   これまで社会保険料・所得税・住民税・通勤手当などを「行の名前」で見分けていた。
--   名前を少し変えると帳簿・年末調整・仕訳で数えられなくなるため、行に種類を持たせる。
--     支給: pay（給与・手当・報酬）/ commute（通勤手当）/ reimburse（立替経費の精算）/ year_end（年末調整の還付）
--     控除: social（社会保険料）/ income_tax（所得税・源泉徴収税）/ resident_tax（住民税）/ year_end（年末調整の徴収）/ other
--   041 より前の行は null のまま（送信済みの行は書き換えない）。null の行はアプリが名前から推し量る。
--   save_payslip（036）と start_payslip_correction（038）を、種類も受け取り・写すように作り直す。
--
-- 【2. year_end_submissions（社員が出す年末調整の申告）】
--   本人がスマホで申告書の内容を入れて「会社に出す」。管理者は内容を見て年末調整に取り込む。
--   管理者が紙から写す方法（year_end_adjustments.declaration に直接）はそのまま使える。
--   本人と admin 以上が読める。本人は、会社が取り込むまで直せる（draft / submitted）。
--   源泉徴収票を電子で受け取る同意（electronic_consent_at）もここに持つ（所得税法 226 条 4 項・
--   施行令 353 条: 電磁的方法で交付するには、方法の種類と内容を示して本人の承諾を得る）。
--
-- 【3. withholding_slip_deliveries（源泉徴収票の交付）】
--   管理者が「本人の画面に出す」と、その時点の PDF を保存し、本人の画面からダウンロードできる。
--   本人と admin 以上が読める。作るのは admin 以上だけ。作り直すと新しい行を足し、前の行は superseded にする。
--
-- 【4. member_payroll_profiles.payee_account（給与の振込先）】
--   全銀形式の振込データ（総合振込）を作るための、本人の振込先口座（銀行・支店の番号と名前のカナ・種目・口座番号・名義のカナ）。
--   admin 以上だけが読み書きできる（給与の設定と同じ）。形はアプリ（zod）で確かめる。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 行の種類
-- -----------------------------------------------------------------------------

alter table public.payslip_items
  add column if not exists category text;

alter table public.payslip_items drop constraint if exists payslip_items_category_valid;
alter table public.payslip_items
  add constraint payslip_items_category_valid check (
    category is null
    or (section = 'earning' and category in ('pay', 'commute', 'reimburse', 'year_end'))
    or (section = 'deduction' and category in ('social', 'income_tax', 'resident_tax', 'year_end', 'other'))
  );

comment on column public.payslip_items.category is
  '行の種類（041）。支給: pay / commute / reimburse / year_end、控除: social / income_tax / resident_tax / year_end / other。null は 041 より前の行（アプリが名前から推し量る）。';


-- -----------------------------------------------------------------------------
-- 1-2. 保存の関数（036 の app.save_payslip に行の種類を足して作り直す。引数は同じ）
-- -----------------------------------------------------------------------------

create or replace function app.save_payslip(
  target_payslip_id uuid,
  target_member_id  uuid,
  target_kind       text,
  target_year       integer,
  target_month      integer,
  target_pay_date   date,
  target_note       text,
  target_items      jsonb,
  target_attendance jsonb   default '{}'::jsonb,
  target_tax_rate   integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  taxable_    boolean;
  category_   text;
  earnings    bigint := 0;
  taxable_sum bigint := 0;
  deduction   bigint := 0;
  ctax        bigint := 0;
  gross       bigint := 0;
  rounding    text;
  attendance_ jsonb;
  att_key     text;
  att_value   jsonb;
  reg_number  text;
  trade       text;
  snapshot    jsonb;
  number_     text;
  new_id      uuid;
  created     boolean := false;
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

  if target_kind not in ('salary', 'contract', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  -- 賞与は会社設定でオンにした会社だけ（オプション）
  if target_kind = 'bonus' and coalesce((
       select value #>> '{}' from public.organization_settings
        where organization_id = org and key = 'payroll_bonus_enabled'), 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'reason', 'bonus_disabled');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  -- 勤怠は給与明細書だけ。決まった項目に 0〜999.9 の数だけ
  attendance_ := coalesce(target_attendance, '{}'::jsonb);
  if jsonb_typeof(attendance_) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  if target_kind <> 'salary' and attendance_ <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  for att_key, att_value in select * from jsonb_each(attendance_) loop
    if att_key not in ('work_days', 'absence_days', 'paid_leave_days', 'work_hours',
                       'overtime_hours', 'late_night_hours', 'holiday_hours')
       or jsonb_typeof(att_value) <> 'number'
       or (att_value #>> '{}')::numeric < 0
       or (att_value #>> '{}')::numeric > 999.9
       or (att_value #>> '{}')::numeric <> round((att_value #>> '{}')::numeric, 2) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
    end if;
  end loop;

  -- 消費税率は業務委託だけ（10 / 8。載せないなら null）
  if target_tax_rate is not null and (target_kind <> 'contract' or target_tax_rate not in (8, 10)) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_tax_rate');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if item ? 'taxable' and jsonb_typeof(item -> 'taxable') <> 'boolean' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    taxable_ := coalesce((item ->> 'taxable')::boolean, true);

    -- 行の種類（041）。無ければ null（名前から推し量る古い行と同じ扱い）
    if item ? 'category' and jsonb_typeof(item -> 'category') not in ('string', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    category_ := nullif(item ->> 'category', '');
    if category_ is not null and not (
         (section_ = 'earning' and category_ in ('pay', 'commute', 'reimburse', 'year_end'))
      or (section_ = 'deduction' and category_ in ('social', 'income_tax', 'resident_tax', 'year_end', 'other'))
    ) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if section_ = 'earning' then
      earnings := earnings + amount_;
      if taxable_ then taxable_sum := taxable_sum + amount_; end if;
    else
      deduction := deduction + amount_;
    end if;
  end loop;

  -- 業務委託の消費税（税抜の報酬の合計に 1 回だけ。端数は請求書と同じ）
  if target_tax_rate is not null then
    select coalesce((select value #>> '{}' from public.organization_settings
                      where organization_id = org and key = 'tax_round'), 'round')
      into rounding;
    if rounding not in ('ceil', 'floor', 'round') then
      rounding := 'round';
    end if;
    ctax := app.round_div(taxable_sum * target_tax_rate, 100, rounding);
  end if;
  gross := earnings + ctax;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- 宛名（業務委託は屋号と登録番号も）。渡した時点の内容を凍結する
  if target_kind = 'contract' then
    select p.registration_number, p.trade_name into reg_number, trade
      from public.member_payroll_profiles p
     where p.organization_id = org and p.member_id = target_member_id;
  end if;
  snapshot := jsonb_build_object(
    'name', coalesce(m.display_name, m.invited_email),
    'email', m.invited_email,
    'employee_code', m.employee_code
  );
  if reg_number is not null then snapshot := snapshot || jsonb_build_object('registration_number', reg_number); end if;
  if trade is not null then snapshot := snapshot || jsonb_build_object('trade_name', trade); end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id            = target_member_id,
           kind                 = kind_,
           year                 = target_year,
           month                = target_month,
           issue_year           = case when slip.slip_number is null then target_year else slip.issue_year end,
           pay_date             = target_pay_date,
           recipient_snapshot   = snapshot,
           gross_total          = gross,
           deduction_total      = deduction,
           net_total            = gross - deduction,
           attendance           = attendance_,
           taxable_total        = taxable_sum,
           consumption_tax_rate = target_tax_rate,
           consumption_tax      = ctax,
           note                 = nullif(btrim(coalesce(target_note, '')), ''),
           recipients           = case when array_length(slip.recipients, 1) is null
                                       then array[m.invited_email] else slip.recipients end,
           status               = 'pending_approval',
           updated_by           = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る（番号はまだ付けない。送るときに付ける。034） ──────
    created := true;
    number_ := null;

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total,
      attendance, taxable_total, consumption_tax_rate, consumption_tax,
      note, recipients, status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      null, null, target_year, snapshot,
      gross, deduction, gross - deduction,
      attendance_, taxable_sum, target_tax_rate, ctax,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable, category)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint,
      case when item ->> 'section' = 'earning' then coalesce((item ->> 'taxable')::boolean, true) else true end,
      nullif(item ->> 'category', '')
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction,
    'consumption_tax', ctax
  );
end;
$$;


comment on function app.save_payslip is
  '給与明細書・賞与明細書・支払明細書を保存する（admin 以上）。合計と業務委託の消費税は行から計算し、引数では受け取らない。勤怠は給与明細書だけ、消費税率は業務委託だけ（036）。行の種類（category）も受け取る（041）。';


-- -----------------------------------------------------------------------------
-- 1-3. 訂正版を作る関数（038 の app.start_payslip_correction。行の種類も写す）
-- -----------------------------------------------------------------------------

create or replace function app.start_payslip_correction(target_payslip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  new_id     uuid := gen_random_uuid();
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 給与明細書・賞与明細書だけ（支払明細書は破棄して作り直す）
  if slip.kind not in ('salary', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable_kind');
  end if;
  if slip.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable',
                              'current_status', slip.status::text);
  end if;
  -- すでに訂正版がある（作りかけ・送信済みのどちらでも）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_corrected',
                              'payslip_id', slip.superseded_by);
  end if;

  -- 先に元の明細を「いまの明細」から外す（1 人 1 月 1 枚の一意インデックスのため）
  update public.payslips set superseded_by = new_id, updated_by = auth.uid() where id = slip.id;

  insert into public.payslips (
    organization_id, id, member_id, kind, year, month, pay_date,
    slip_number, sequence_number, issue_year, recipient_snapshot,
    gross_total, deduction_total, net_total,
    attendance, taxable_total, consumption_tax_rate, consumption_tax,
    note, recipients, status, corrects_payslip_id, created_by, updated_by
  ) values (
    slip.organization_id, new_id, slip.member_id, slip.kind, slip.year, slip.month, slip.pay_date,
    null, null, slip.year, slip.recipient_snapshot,
    slip.gross_total, slip.deduction_total, slip.net_total,
    slip.attendance, slip.taxable_total, slip.consumption_tax_rate, slip.consumption_tax,
    slip.note, slip.recipients, 'pending_approval', slip.id, auth.uid(), auth.uid()
  );

  insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable, category)
  select organization_id, new_id, line_no, section, name, amount, taxable, category
    from public.payslip_items
   where payslip_id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', new_id, 'original_id', slip.id);
end;
$$;


-- -----------------------------------------------------------------------------
-- 2. 社員が出す年末調整の申告
-- -----------------------------------------------------------------------------

create table if not exists public.year_end_submissions (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id) on delete restrict,
  year            integer not null,

  declaration  jsonb not null default '{}'::jsonb,
  status       text  not null default 'draft',
  submitted_at timestamptz,
  -- 会社が年末調整に取り込んだ日時（取り込んだ後は本人は直せない）
  accepted_at  timestamptz,
  accepted_by  uuid references public.users (id),
  -- 源泉徴収票を電子で受け取ることへの同意
  electronic_consent_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  unique (organization_id, member_id, year),

  constraint year_end_submissions_valid check (
    year between 2020 and 2100
    and jsonb_typeof(declaration) = 'object'
    and status in ('draft', 'submitted', 'accepted')
    and ((status = 'draft') or submitted_at is not null)
    and ((status = 'accepted') = (accepted_at is not null))
  )
);

comment on table public.year_end_submissions is
  '社員が出す年末調整の申告（1 人 1 年 1 行。041・ADR 0027）。本人と admin 以上が読める。本人は取り込まれるまで直せる。';

drop trigger if exists year_end_submissions_set_updated_at on public.year_end_submissions;
create trigger year_end_submissions_set_updated_at
  before update on public.year_end_submissions
  for each row execute function app.set_updated_at();

alter table public.year_end_submissions enable row level security;
alter table public.year_end_submissions force row level security;
revoke all on public.year_end_submissions from anon, authenticated;
grant select, insert, update on public.year_end_submissions to authenticated;

drop policy if exists year_end_submissions_select on public.year_end_submissions;
create policy year_end_submissions_select on public.year_end_submissions
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- 本人だけが自分の申告を作れる（管理者が代わりに作るときは year_end_adjustments に直接入れる）
drop policy if exists year_end_submissions_insert on public.year_end_submissions;
create policy year_end_submissions_insert on public.year_end_submissions
  for insert to authenticated
  with check (
    member_id = (select app.current_member_id(organization_id))
    and status in ('draft', 'submitted')
    and accepted_at is null
  );

-- 本人と admin 以上が更新できる。何を変えてよいかはトリガ（下）で細かく決める
drop policy if exists year_end_submissions_update on public.year_end_submissions;
create policy year_end_submissions_update on public.year_end_submissions
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  )
  with check (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- 【変えてよいもの】
--   本人      : 取り込まれる前は申告の中身・状態（draft / submitted）・同意。取り込まれた後は同意だけ
--   管理者    : 状態（取り込み accepted・差し戻し draft）と取り込みの記録だけ。申告の中身と同意は変えない
create or replace function app.guard_year_end_submission()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  is_self boolean := new.member_id = app.current_member_id(new.organization_id);
begin
  if new.member_id is distinct from old.member_id
  or new.organization_id is distinct from old.organization_id
  or new.year is distinct from old.year then
    raise exception 'year_end_submissions: member and year cannot be changed'
      using errcode = 'restrict_violation';
  end if;

  if is_self then
    if old.status = 'accepted' then
      if new.declaration is distinct from old.declaration
      or new.status is distinct from old.status
      or new.submitted_at is distinct from old.submitted_at
      or new.accepted_at is distinct from old.accepted_at
      or new.accepted_by is distinct from old.accepted_by then
        raise exception 'year_end_submissions: accepted declaration cannot be changed by the member'
          using errcode = 'restrict_violation';
      end if;
    elsif new.status = 'accepted' or new.accepted_at is not null or new.accepted_by is not null then
      raise exception 'year_end_submissions: only an admin can accept'
        using errcode = 'restrict_violation';
    end if;
  else
    if new.declaration is distinct from old.declaration
    or new.electronic_consent_at is distinct from old.electronic_consent_at
    or new.submitted_at is distinct from old.submitted_at then
      raise exception 'year_end_submissions: only the member can change the declaration and consent'
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists year_end_submissions_guard on public.year_end_submissions;
create trigger year_end_submissions_guard
  before update on public.year_end_submissions
  for each row execute function app.guard_year_end_submission();

create index if not exists year_end_submissions_year_idx
  on public.year_end_submissions (organization_id, year);

-- -----------------------------------------------------------------------------
-- 3. 源泉徴収票の交付
-- -----------------------------------------------------------------------------

create table if not exists public.withholding_slip_deliveries (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id) on delete restrict,
  year            integer not null,
  file_id         uuid not null references public.files (id) on delete restrict,
  -- 確定した年末調整の結果で作ったか（無ければ支払金額と徴収した税額だけ）
  adjusted        boolean not null default false,
  published_at    timestamptz not null default now(),
  -- 作り直したとき、前の交付に入る（本人の画面には新しい方だけを出す）
  superseded_at   timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  constraint withholding_slip_deliveries_valid check (year between 2020 and 2100)
);

comment on table public.withholding_slip_deliveries is
  '源泉徴収票の交付（041・ADR 0027）。管理者が本人の画面に出した PDF。本人と admin 以上が読める。作れるのは admin 以上。';

drop trigger if exists withholding_slip_deliveries_set_updated_at on public.withholding_slip_deliveries;
create trigger withholding_slip_deliveries_set_updated_at
  before update on public.withholding_slip_deliveries
  for each row execute function app.set_updated_at();

alter table public.withholding_slip_deliveries enable row level security;
alter table public.withholding_slip_deliveries force row level security;
revoke all on public.withholding_slip_deliveries from anon, authenticated;
grant select, insert, update on public.withholding_slip_deliveries to authenticated;

drop policy if exists withholding_slip_deliveries_select on public.withholding_slip_deliveries;
create policy withholding_slip_deliveries_select on public.withholding_slip_deliveries
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

drop policy if exists withholding_slip_deliveries_insert on public.withholding_slip_deliveries;
create policy withholding_slip_deliveries_insert on public.withholding_slip_deliveries
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.organization_members m
       where m.id = withholding_slip_deliveries.member_id
         and m.organization_id = withholding_slip_deliveries.organization_id
    )
  );

drop policy if exists withholding_slip_deliveries_update on public.withholding_slip_deliveries;
create policy withholding_slip_deliveries_update on public.withholding_slip_deliveries
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.has_role(organization_id, 'admin')));

create index if not exists withholding_slip_deliveries_member_idx
  on public.withholding_slip_deliveries (organization_id, member_id, year);

-- 交付した記録は書き換えない（本人に渡した書類の記録）。作り直したときに「前の交付」とする印だけを付けられる
create or replace function app.guard_withholding_slip_delivery()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.organization_id is distinct from old.organization_id
  or new.member_id is distinct from old.member_id
  or new.year is distinct from old.year
  or new.file_id is distinct from old.file_id
  or new.adjusted is distinct from old.adjusted
  or new.published_at is distinct from old.published_at
  or (old.superseded_at is not null and new.superseded_at is distinct from old.superseded_at) then
    raise exception 'withholding_slip_deliveries: a delivery can only be marked as superseded'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists withholding_slip_deliveries_guard on public.withholding_slip_deliveries;
create trigger withholding_slip_deliveries_guard
  before update on public.withholding_slip_deliveries
  for each row execute function app.guard_withholding_slip_delivery();

-- -----------------------------------------------------------------------------
-- 4. 給与の振込先
-- -----------------------------------------------------------------------------

alter table public.member_payroll_profiles
  add column if not exists payee_account jsonb;

alter table public.member_payroll_profiles drop constraint if exists member_payroll_profiles_payee_valid;
alter table public.member_payroll_profiles
  add constraint member_payroll_profiles_payee_valid
    check (payee_account is null or jsonb_typeof(payee_account) = 'object');

comment on column public.member_payroll_profiles.payee_account is
  '給与の振込先（041）。{"bankCode":"0001","bankName":"ﾐｽﾞﾎ","branchCode":"001","branchName":"ﾄｳｷﾖｳ","accountType":"ordinary|checking|savings","accountNumber":"1234567","holderKana":"ﾔﾏﾀﾞ ﾀﾛｳ"}。全銀形式の振込データに使う。';

-- ═══════════════════════════════════════════════════════════════════════
-- 042_performance_site_weeks.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 042. 現場ごとの週の区切り（週ごとに開始日・終了日を直す）（ADR 0029）
--
-- 【利用者の指示 2026-11-01】
--   「現場ごとで祝日や休日が週で変わるため週の始まりと終わりの認識が異なります。
--    そのため現場単位で週の開始と終了を選択できるようにしたいです。
--    実績が基本的に当日入力なので過去のも自由自在に変更できるようにしたいです。」
--   （週ごとに開始日・終了日を直す形を選んだ）
--
-- 【持ち方】
--   現場の「週のはじまり」の曜日（029）で決まる週を「基本の週」とし、その初日（week_of）ごとに
--   実際の初日（start_date）だけを持つ。週の終わりは「次の週の初日の前日」。
--   こうすると週と週のあいだに隙間も重なりもできない（終わりを動かすと、次の週の初日も一緒に動く）。
--   行が無い週は基本どおり。基本に戻すときは start_date = week_of にする（行は消さない。削除の権限は作らない）。
--   実際の初日は、基本の初日から前後 6 日以内（それより動かすと週の順番が入れ替わる）。
--   前後の週と順番が崩れないこと（どの週も 1 日以上あること）はアプリが確かめる（domain/weekly.ts）。
--
-- 【誰が触れるか】
--   読むのは会社のメンバー全員（週次の集計に使う）。直すのは admin 以上（実績のマスタと同じ）。
--   過去の週も直せる（集計は読むたびに計算し直すので、直した時点から過去の週次の数字も変わる）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

create table if not exists public.performance_site_weeks (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  site_id         uuid not null references public.performance_sites (id) on delete restrict,
  -- 基本の週の初日（現場の「週のはじまり」の曜日の日）
  week_of         date not null,
  -- 実際の初日
  start_date      date not null,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_site_weeks_unique unique (site_id, week_of),
  constraint performance_site_weeks_near check (start_date between week_of - 6 and week_of + 6)
);

comment on table public.performance_site_weeks is
  '現場ごとの週の区切り（042）。基本の週の初日（week_of）ごとの実際の初日。週の終わりは次の週の初日の前日。行の無い週は基本どおり。';

create index if not exists performance_site_weeks_org_idx
  on public.performance_site_weeks (organization_id, site_id, week_of);

drop trigger if exists performance_site_weeks_set_updated_at on public.performance_site_weeks;
create trigger performance_site_weeks_set_updated_at
  before update on public.performance_site_weeks
  for each row execute function app.set_updated_at();

alter table public.performance_site_weeks enable row level security;
alter table public.performance_site_weeks force row level security;

revoke all on public.performance_site_weeks from anon, authenticated;
grant select, insert, update on public.performance_site_weeks to authenticated;

drop policy if exists performance_site_weeks_select on public.performance_site_weeks;
create policy performance_site_weeks_select on public.performance_site_weeks
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 現場が同じ会社のものであることも確かめる（ほかの会社の現場の週を作らせない）
drop policy if exists performance_site_weeks_insert on public.performance_site_weeks;
create policy performance_site_weeks_insert on public.performance_site_weeks
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.performance_sites s
       where s.id = site_id and s.organization_id = performance_site_weeks.organization_id
    )
  );

drop policy if exists performance_site_weeks_update on public.performance_site_weeks;
create policy performance_site_weeks_update on public.performance_site_weeks
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check (
    (select app.is_member(organization_id))
    and exists (
      select 1 from public.performance_sites s
       where s.id = site_id and s.organization_id = performance_site_weeks.organization_id
    )
  );

-- ═══════════════════════════════════════════════════════════════════════
-- 043_license_and_custom_roles.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 043. 有料オプションの鍵と、会社ごとに自由に作る役職（ADR 0030）
--
-- 【利用者の指示 2026-11-02】
--   「Vertexに導入した方にだけ追加したい機能があります」「権限をVertex専用にしたいためです。追加料金なのでこれをしたいです」
--   「鍵だけ設定して中身を会社単位で自由に変更することできますか？」→「では鍵にします」
--   （最初の機能は「役職を自由に作る」。中身を直すのは提供する側とオーナー）
--
-- 【この migration でしていること】
--   1. organization_licenses … 有料オプションの鍵。画面・API からは誰も書けない（authenticated に insert / update を与えない）
--   2. organization_roles    … 会社ごとの役職（名前・できること）。鍵のある会社のオーナーだけが作れる
--   3. organization_members.custom_role_id … その人の役職
--   4. app.has_capability(org, cap) … 「その人が、その操作をしてよいか」の判定。
--      役職が無い（または鍵が無い）人は、これまでの has_role / can_view_all と同じ結果になる
--   5. ポリシー 75 本（＋ストレージの追加ポリシー）・関数 27 本の has_role / can_view_all / role_rank の判定を has_capability に置き換える
--   6. メンバー・役職の所属の会社と番号を書き換えさせない。鍵の行は鍵の中身と一致させる
--      （すべての migration を流した状態の定義から機械的に作った。対応はそれぞれの直前のコメント）
--
-- 【鍵の署名を DB で確かめない理由】
--   Postgres に Ed25519 を確かめる標準の手段が無い。organization_licenses に書けるのは DB の管理者だけで、
--   DB の管理者は元々何でもできるため防ぐ対象にしない。アプリは署名と会社の番号を確かめてから機能を出す。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 有料オプションの鍵
-- -----------------------------------------------------------------------------

create table if not exists public.organization_licenses (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- RKY1.<内容>.<署名>（ADR 0030）。秘密の情報ではない
  license_key     text not null,
  -- 鍵の中身の機能の写し（DB の判定に使う。アプリは鍵そのものを確かめる）
  features        text[] not null,
  note            text,
  -- 止めるときに入れる（行は消さない）
  revoked_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint organization_licenses_key_shape check (license_key ~ '^RKY1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  constraint organization_licenses_features_known check (features <@ array['custom_roles']::text[] and array_length(features, 1) >= 1),
  constraint organization_licenses_unique unique (organization_id, license_key)
);

comment on table public.organization_licenses is
  '有料オプションの鍵（043・ADR 0030）。書けるのは DB の管理者だけ（SQL Editor）。アプリは署名と会社の番号を確かめてから機能を出す。';

drop trigger if exists organization_licenses_set_updated_at on public.organization_licenses;
create trigger organization_licenses_set_updated_at
  before update on public.organization_licenses
  for each row execute function app.set_updated_at();

alter table public.organization_licenses enable row level security;
alter table public.organization_licenses force row level security;

revoke all on public.organization_licenses from anon, authenticated;
-- 読むだけ。insert / update / delete の権限は与えない（画面・API から鍵を入れさせない）
grant select on public.organization_licenses to authenticated;

drop policy if exists organization_licenses_select on public.organization_licenses;
create policy organization_licenses_select on public.organization_licenses
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 鍵の内容（JSON）を読む。署名は確かめない（アプリが確かめる）。形が崩れていれば null
create or replace function app.license_payload(license_key text)
returns jsonb
language plpgsql
immutable
as $$
declare
  body text := split_part(license_key, '.', 2);
begin
  body := translate(body, '-_', '+/');
  body := body || repeat('=', (4 - length(body) % 4) % 4);
  return convert_from(decode(body, 'base64'), 'UTF8')::jsonb;
exception when others then
  return null;
end;
$$;

-- 鍵の行は、鍵の中身（会社の番号・機能）と一致させる。
--   一致しない行があると、DB は機能ありと判定し、アプリ（署名と中身を確かめる）は機能なしと判定して食い違う。
--   別の会社の鍵を貼り間違えたときも、ここで止まる。
create or replace function app.check_license_row()
returns trigger
language plpgsql
as $$
declare
  payload jsonb := app.license_payload(new.license_key);
  key_features text[];
begin
  if payload is null or payload->>'v' <> '1' then
    raise exception '鍵の形が正しくありません' using errcode = 'check_violation';
  end if;
  if lower(payload->>'org') is distinct from lower(new.organization_id::text) then
    raise exception 'この鍵は別の会社のものです（鍵の会社の番号: %）', payload->>'org' using errcode = 'check_violation';
  end if;
  select coalesce(array_agg(f order by f), '{}') into key_features
    from jsonb_array_elements_text(payload->'features') as f
   where f = any (array['custom_roles']::text[]);
  if key_features is distinct from (select coalesce(array_agg(f order by f), '{}') from unnest(new.features) as f) then
    raise exception '機能の欄が鍵の中身と一致しません（鍵: %）', key_features using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists organization_licenses_check_row on public.organization_licenses;
create trigger organization_licenses_check_row
  before insert or update on public.organization_licenses
  for each row execute function app.check_license_row();

create or replace function app.has_feature(org uuid, feature text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_licenses l
     where l.organization_id = org
       and l.revoked_at is null
       and feature = any (l.features)
  );
$$;

comment on function app.has_feature is '有料オプションの鍵がその会社に入っているか（043）。署名はアプリで確かめる。';

revoke execute on function app.has_feature(uuid, text) from public;
grant execute on function app.has_feature(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. できること（Capability）の一覧と、役職の無い人の既定
--    src/modules/auth/domain/roles.ts と一致させること
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.manage',
    'payslip.manage', 'master.manage', 'line.manage', 'audit.view',
    'organization.manage'
  ]::text[];
$$;

-- 役職に付けられるもの（organization.manage はオーナーだけ。役職には付けない）
create or replace function app.capabilities_for_roles()
returns text[]
language sql
immutable
as $$
  select array_remove(app.capabilities_all(), 'organization.manage');
$$;

-- 役職の無い人の既定。これまでの has_role / can_view_all と同じ結果になる
create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all')
      then role in ('viewer', 'admin', 'owner')
    when cap in ('expense.create', 'invoice.create', 'received_invoice.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    when cap = 'organization.manage'
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- 役職のできることに含まれるか。操作に要る「見る」「作る」は、操作から引き継ぐ
--   （承認・精算できる人は経費の全員分を、代理入力できる人は実績の全員分を見られないと操作できないため）
create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'settlement.execute']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.manage']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send']::text[])
      -- 承認・代理入力・送信できる人は、その分野の「作る」もできる
      --   （代理入力・ほかの人の交通費・送信の関数は、先に「作る」を確かめるため）
      or (cap = 'expense.create' and caps && array['expense.approve']::text[])
      or (cap = 'performance.create' and caps && array['performance.manage']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[]);
$$;

revoke execute on function app.capability_default(app.member_role, text) from public;
revoke execute on function app.role_grants(text[], text) from public;
grant execute on function app.capabilities_all() to authenticated;
grant execute on function app.capabilities_for_roles() to authenticated;
grant execute on function app.capability_default(app.member_role, text) to authenticated;
grant execute on function app.role_grants(text[], text) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 役職
-- -----------------------------------------------------------------------------

create table if not exists public.organization_roles (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  name            text not null,
  capabilities    text[] not null default '{}',
  sort_order      integer not null default 0,
  -- 使わなくなったら外す（削除はしない。外せるのは、その役職の人がいないときだけ。アプリが確かめる）
  is_active       boolean not null default true,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint organization_roles_org_id_unique unique (organization_id, id),
  constraint organization_roles_name_unique unique (organization_id, name),
  constraint organization_roles_name_length check (char_length(btrim(name)) between 1 and 30),
  constraint organization_roles_capabilities_known check (capabilities <@ app.capabilities_for_roles())
);

comment on table public.organization_roles is
  '会社ごとの役職（043・ADR 0030）。できることは capabilities（organization.manage は付けられない）。鍵（custom_roles）のある会社だけで使う。';

create index if not exists organization_roles_org_idx
  on public.organization_roles (organization_id, sort_order);

drop trigger if exists organization_roles_set_updated_at on public.organization_roles;
create trigger organization_roles_set_updated_at
  before update on public.organization_roles
  for each row execute function app.set_updated_at();

alter table public.organization_roles enable row level security;
alter table public.organization_roles force row level security;

revoke all on public.organization_roles from anon, authenticated;
grant select, insert, update on public.organization_roles to authenticated;

drop policy if exists organization_roles_select on public.organization_roles;
create policy organization_roles_select on public.organization_roles
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 作る・直すのは、鍵のある会社のオーナーだけ
drop policy if exists organization_roles_insert on public.organization_roles;
create policy organization_roles_insert on public.organization_roles
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'owner'))
    and (select app.has_feature(organization_id, 'custom_roles'))
  );

drop policy if exists organization_roles_update on public.organization_roles;
create policy organization_roles_update on public.organization_roles
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'owner'))
    and (select app.has_feature(organization_id, 'custom_roles'))
  )
  -- 書き換えた後の行でも同じ条件（organization_id を書き換えて、自分がオーナーでない会社へ移させない）
  with check (
    (select app.has_role(organization_id, 'owner'))
    and (select app.has_feature(organization_id, 'custom_roles'))
  );

-- その人の役職。役職を付けた人のロールは member にする（鍵が外れたら member として動く）
alter table public.organization_members
  add column if not exists custom_role_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organization_members_custom_role_fkey') then
    alter table public.organization_members
      add constraint organization_members_custom_role_fkey
      foreign key (organization_id, custom_role_id)
      references public.organization_roles (organization_id, id)
      on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'organization_members_custom_role_is_member') then
    alter table public.organization_members
      add constraint organization_members_custom_role_is_member
      check (custom_role_id is null or role = 'member');
  end if;
end;
$$;

comment on column public.organization_members.custom_role_id is
  'その人の役職（043）。空ならロールで決まる。役職があるときのロールは member（鍵が外れたら member として動く）。';

create index if not exists organization_members_custom_role_idx
  on public.organization_members (organization_id, custom_role_id)
  where custom_role_id is not null;

-- 所属の会社と番号は、作った後に書き換えさせない（メンバー・役職）。
--   書き換えられると、ある会社のオーナーが、自分が所属している別の会社へ人や役職を移せてしまう。
create or replace function app.guard_identity_columns()
returns trigger
language plpgsql
as $$
begin
  if new.organization_id is distinct from old.organization_id or new.id is distinct from old.id then
    raise exception '所属の会社と番号は変えられません（%）', tg_table_name
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists organization_members_guard_identity on public.organization_members;
create trigger organization_members_guard_identity
  before update on public.organization_members
  for each row execute function app.guard_identity_columns();

drop trigger if exists organization_roles_guard_identity on public.organization_roles;
create trigger organization_roles_guard_identity
  before update on public.organization_roles
  for each row execute function app.guard_identity_columns();

-- -----------------------------------------------------------------------------
-- 4. 判定
-- -----------------------------------------------------------------------------

create or replace function app.has_capability(org uuid, cap text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
      left join public.organization_roles r
        on r.organization_id = m.organization_id
       and r.id = m.custom_role_id
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
       and case
             when m.role = 'owner' then true
             when m.custom_role_id is not null and app.has_feature(org, 'custom_roles')
               then coalesce(r.is_active and app.role_grants(r.capabilities, cap), false)
             else app.capability_default(m.role, cap)
           end
  );
$$;

comment on function app.has_capability is
  '呼び出し元がその会社でその操作をしてよいか（043・ADR 0030）。owner は常に可。役職があり鍵があれば役職で、それ以外はロールの既定で決める。';

revoke execute on function app.has_capability(uuid, text) from public;
grant execute on function app.has_capability(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. ポリシーの置き換え（has_role / can_view_all → has_capability）
-- -----------------------------------------------------------------------------

-- audit_logs select: admin→audit.view
alter policy audit_logs_select on public.audit_logs
  using (( SELECT app.has_capability(audit_logs.organization_id, 'audit.view')));

-- bank_accounts insert: admin→master.manage
alter policy bank_accounts_insert on public.bank_accounts
  with check (( SELECT app.has_capability(bank_accounts.organization_id, 'master.manage')));

-- bank_accounts update: admin→master.manage
alter policy bank_accounts_update on public.bank_accounts
  using (( SELECT app.has_capability(bank_accounts.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(bank_accounts.organization_id) AS is_member));

-- departments insert: admin→master.manage
alter policy departments_insert on public.departments
  with check (( SELECT app.has_capability(departments.organization_id, 'master.manage')));

-- departments update: admin→master.manage
alter policy departments_update on public.departments
  using (( SELECT app.has_capability(departments.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(departments.organization_id) AS is_member));

-- email_events select: admin→invoice.send
alter policy email_events_select on public.email_events
  using (( SELECT app.has_capability(email_events.organization_id, 'invoice.send')));

-- email_messages select: admin→invoice.send
alter policy email_messages_select on public.email_messages
  using (( SELECT app.has_capability(email_messages.organization_id, 'invoice.send')));

-- expense_categories insert: admin→master.manage
alter policy expense_categories_insert on public.expense_categories
  with check (( SELECT app.has_capability(expense_categories.organization_id, 'master.manage')));

-- expense_categories update: admin→master.manage
alter policy expense_categories_update on public.expense_categories
  using (( SELECT app.has_capability(expense_categories.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(expense_categories.organization_id) AS is_member));

-- expenses insert: member→expense.create
alter policy expenses_insert on public.expenses
  with check (( SELECT app.has_capability(expenses.organization_id, 'expense.create')));

-- expenses select: view→expense.view_all
alter policy expenses_select on public.expenses
  using ((( SELECT app.has_capability(expenses.organization_id, 'expense.view_all')) OR (payer_member_id = ( SELECT app.current_member_id(expenses.organization_id) AS current_member_id)) OR (created_by = ( SELECT auth.uid() AS uid))));

-- expenses update: admin→expense.approve
alter policy expenses_update on public.expenses
  using ((( SELECT app.has_capability(expenses.organization_id, 'expense.approve')) OR ((status = ANY (ARRAY['draft'::app.expense_status, 'returned'::app.expense_status])) AND (payer_member_id = ( SELECT app.current_member_id(expenses.organization_id) AS current_member_id)))))
  with check (( SELECT app.is_member(expenses.organization_id) AS is_member));

-- files insert: member→ANY_CREATE
alter policy files_insert on public.files
  with check (( SELECT ((select app.has_capability(files.organization_id, 'expense.create')) or (select app.has_capability(files.organization_id, 'invoice.create')) or (select app.has_capability(files.organization_id, 'received_invoice.create')) or (select app.has_capability(files.organization_id, 'performance.create')) or (select app.has_capability(files.organization_id, 'payslip.manage')))));

-- integrations insert: owner→organization.manage
alter policy integrations_insert on public.integrations
  with check (( SELECT app.has_capability(integrations.organization_id, 'organization.manage')));

-- integrations select: owner→organization.manage
alter policy integrations_select on public.integrations
  using (( SELECT app.has_capability(integrations.organization_id, 'organization.manage')));

-- integrations update: owner→organization.manage
alter policy integrations_update on public.integrations
  using (( SELECT app.has_capability(integrations.organization_id, 'organization.manage')))
  with check (( SELECT app.has_capability(integrations.organization_id, 'organization.manage')));

-- invoice_counters select: admin→invoice.send
alter policy invoice_counters_select on public.invoice_counters
  using (( SELECT app.has_capability(invoice_counters.organization_id, 'invoice.send')));

-- invoice_items insert: member→invoice.create
alter policy invoice_items_insert on public.invoice_items
  with check (( SELECT app.has_capability(invoice_items.organization_id, 'invoice.create')));

-- invoice_items update: member→invoice.create
alter policy invoice_items_update on public.invoice_items
  using (( SELECT app.has_capability(invoice_items.organization_id, 'invoice.create')))
  with check (( SELECT app.is_member(invoice_items.organization_id) AS is_member));

-- invoice_payments insert: admin→invoice.send
alter policy invoice_payments_insert on public.invoice_payments
  with check (( SELECT app.has_capability(invoice_payments.organization_id, 'invoice.send')));

-- invoice_payments update: admin→invoice.send
alter policy invoice_payments_update on public.invoice_payments
  using (( SELECT app.has_capability(invoice_payments.organization_id, 'invoice.send')))
  with check (( SELECT app.is_member(invoice_payments.organization_id) AS is_member));

-- invoices insert: member→invoice.create
alter policy invoices_insert on public.invoices
  with check (( SELECT app.has_capability(invoices.organization_id, 'invoice.create')));

-- invoices update: admin→invoice.send, member→invoice.create
alter policy invoices_update on public.invoices
  using ((( SELECT app.has_capability(invoices.organization_id, 'invoice.send')) OR ((status = ANY (ARRAY['draft'::app.invoice_status, 'pending_approval'::app.invoice_status])) AND ( SELECT app.has_capability(invoices.organization_id, 'invoice.create')))))
  with check (( SELECT app.is_member(invoices.organization_id) AS is_member));

-- line_accounts select: admin→line.manage
alter policy line_accounts_select on public.line_accounts
  using ((( SELECT app.has_capability(line_accounts.organization_id, 'line.manage')) OR (member_id = ( SELECT app.current_member_id(line_accounts.organization_id) AS current_member_id))));

-- line_messages select: admin→line.manage
alter policy line_messages_select on public.line_messages
  using (( SELECT app.has_capability(line_messages.organization_id, 'line.manage')));

-- member_payroll_profiles insert: admin→payslip.manage
alter policy member_payroll_profiles_insert on public.member_payroll_profiles
  with check ((( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payslip.manage')) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = member_payroll_profiles.member_id) AND (m.organization_id = member_payroll_profiles.organization_id))))));

-- member_payroll_profiles select: admin→payslip.manage
alter policy member_payroll_profiles_select on public.member_payroll_profiles
  using (( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payslip.manage')));

-- member_payroll_profiles update: admin→payslip.manage
alter policy member_payroll_profiles_update on public.member_payroll_profiles
  using (( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payslip.manage')))
  with check ((( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payslip.manage')) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = member_payroll_profiles.member_id) AND (m.organization_id = member_payroll_profiles.organization_id))))));

-- organization_members insert: owner→organization.manage
alter policy organization_members_insert on public.organization_members
  with check (( SELECT app.has_capability(organization_members.organization_id, 'organization.manage')));

-- organization_members update: owner→organization.manage
alter policy organization_members_update on public.organization_members
  using (( SELECT app.has_capability(organization_members.organization_id, 'organization.manage')))
  -- 書き換えた後の行でも、その会社のオーナーであること（043 で強めた。所属の会社を書き換えて、別の会社に人を移させない）
  with check (( SELECT app.has_capability(organization_members.organization_id, 'organization.manage')));

-- organization_settings insert: owner→organization.manage
alter policy organization_settings_insert on public.organization_settings
  with check (( SELECT app.has_capability(organization_settings.organization_id, 'organization.manage')));

-- organization_settings update: owner→organization.manage
alter policy organization_settings_update on public.organization_settings
  using (( SELECT app.has_capability(organization_settings.organization_id, 'organization.manage')))
  with check (( SELECT app.is_member(organization_settings.organization_id) AS is_member));

-- organizations update: owner→organization.manage
alter policy organizations_update on public.organizations
  using (( SELECT app.has_capability(organizations.id, 'organization.manage')))
  with check (( SELECT app.is_member(organizations.id) AS is_member));

-- partners insert: admin→master.manage
alter policy partners_insert on public.partners
  with check (( SELECT app.has_capability(partners.organization_id, 'master.manage')));

-- partners update: admin→master.manage
alter policy partners_update on public.partners
  using (( SELECT app.has_capability(partners.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(partners.organization_id) AS is_member));

-- payment_terms insert: admin→master.manage
alter policy payment_terms_insert on public.payment_terms
  with check (( SELECT app.has_capability(payment_terms.organization_id, 'master.manage')));

-- payment_terms update: admin→master.manage
alter policy payment_terms_update on public.payment_terms
  using (( SELECT app.has_capability(payment_terms.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(payment_terms.organization_id) AS is_member));

-- payslip_items insert: admin→payslip.manage
alter policy payslip_items_insert on public.payslip_items
  with check (( SELECT app.has_capability(payslip_items.organization_id, 'payslip.manage')));

-- payslip_items select: admin→payslip.manage
alter policy payslip_items_select on public.payslip_items
  using ((EXISTS ( SELECT 1
   FROM payslips p
  WHERE ((p.id = payslip_items.payslip_id) AND (( SELECT app.has_capability(p.organization_id, 'payslip.manage')) OR ((p.member_id = ( SELECT app.current_member_id(p.organization_id) AS current_member_id)) AND (p.sent_at IS NOT NULL)))))));

-- payslip_items update: admin→payslip.manage
alter policy payslip_items_update on public.payslip_items
  using (( SELECT app.has_capability(payslip_items.organization_id, 'payslip.manage')))
  with check (( SELECT app.is_member(payslip_items.organization_id) AS is_member));

-- payslips insert: admin→payslip.manage
alter policy payslips_insert on public.payslips
  with check (( SELECT app.has_capability(payslips.organization_id, 'payslip.manage')));

-- payslips select: admin→payslip.manage
alter policy payslips_select on public.payslips
  using ((( SELECT app.has_capability(payslips.organization_id, 'payslip.manage')) OR ((member_id = ( SELECT app.current_member_id(payslips.organization_id) AS current_member_id)) AND (sent_at IS NOT NULL))));

-- payslips update: admin→payslip.manage
alter policy payslips_update on public.payslips
  using (( SELECT app.has_capability(payslips.organization_id, 'payslip.manage')))
  with check (( SELECT app.is_member(payslips.organization_id) AS is_member));

-- performance_businesses insert: admin→master.manage
alter policy performance_businesses_insert on public.performance_businesses
  with check (( SELECT app.has_capability(performance_businesses.organization_id, 'master.manage')));

-- performance_businesses update: admin→master.manage
alter policy performance_businesses_update on public.performance_businesses
  using (( SELECT app.has_capability(performance_businesses.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(performance_businesses.organization_id) AS is_member));

-- performance_carriers insert: admin→master.manage
alter policy performance_carriers_insert on public.performance_carriers
  with check (( SELECT app.has_capability(performance_carriers.organization_id, 'master.manage')));

-- performance_carriers update: admin→master.manage
alter policy performance_carriers_update on public.performance_carriers
  using (( SELECT app.has_capability(performance_carriers.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(performance_carriers.organization_id) AS is_member));

-- performance_days insert: member→performance.create
alter policy performance_days_insert on public.performance_days
  with check (( SELECT app.has_capability(performance_days.organization_id, 'performance.create')));

-- performance_days select: view→performance.view_all
alter policy performance_days_select on public.performance_days
  using ((( SELECT app.has_capability(performance_days.organization_id, 'performance.view_all')) OR (member_id = ( SELECT app.current_member_id(performance_days.organization_id) AS current_member_id)) OR (created_by = ( SELECT auth.uid() AS uid))));

-- performance_days update: admin→performance.manage
alter policy performance_days_update on public.performance_days
  using ((( SELECT app.has_capability(performance_days.organization_id, 'performance.manage')) OR (member_id = ( SELECT app.current_member_id(performance_days.organization_id) AS current_member_id))))
  with check (( SELECT app.is_member(performance_days.organization_id) AS is_member));

-- performance_site_weeks insert: admin→master.manage
alter policy performance_site_weeks_insert on public.performance_site_weeks
  with check ((( SELECT app.has_capability(performance_site_weeks.organization_id, 'master.manage')) AND (EXISTS ( SELECT 1
   FROM performance_sites s
  WHERE ((s.id = performance_site_weeks.site_id) AND (s.organization_id = performance_site_weeks.organization_id))))));

-- performance_site_weeks update: admin→master.manage
alter policy performance_site_weeks_update on public.performance_site_weeks
  using (( SELECT app.has_capability(performance_site_weeks.organization_id, 'master.manage')))
  with check ((( SELECT app.is_member(performance_site_weeks.organization_id) AS is_member) AND (EXISTS ( SELECT 1
   FROM performance_sites s
  WHERE ((s.id = performance_site_weeks.site_id) AND (s.organization_id = performance_site_weeks.organization_id))))));

-- performance_sites insert: admin→master.manage
alter policy performance_sites_insert on public.performance_sites
  with check (( SELECT app.has_capability(performance_sites.organization_id, 'master.manage')));

-- performance_sites update: admin→master.manage
alter policy performance_sites_update on public.performance_sites
  using (( SELECT app.has_capability(performance_sites.organization_id, 'master.manage')))
  with check (( SELECT app.is_member(performance_sites.organization_id) AS is_member));

-- performance_submission_exceptions insert: admin→performance.manage, member→performance.create
alter policy performance_submission_exceptions_insert on public.performance_submission_exceptions
  with check ((( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.manage')) OR (( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.create')) AND (member_id = ( SELECT app.current_member_id(performance_submission_exceptions.organization_id) AS current_member_id)))));

-- performance_submission_exceptions update: admin→performance.manage
alter policy performance_submission_exceptions_update on public.performance_submission_exceptions
  using ((( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.manage')) OR (member_id = ( SELECT app.current_member_id(performance_submission_exceptions.organization_id) AS current_member_id))))
  with check (( SELECT app.is_member(performance_submission_exceptions.organization_id) AS is_member));

-- performance_submission_settings insert: admin→performance.manage
alter policy performance_submission_settings_insert on public.performance_submission_settings
  with check (( SELECT app.has_capability(performance_submission_settings.organization_id, 'performance.manage')));

-- performance_submission_settings update: admin→performance.manage
alter policy performance_submission_settings_update on public.performance_submission_settings
  using (( SELECT app.has_capability(performance_submission_settings.organization_id, 'performance.manage')))
  with check (( SELECT app.is_member(performance_submission_settings.organization_id) AS is_member));

-- receipts insert: member→expense.create
alter policy receipts_insert on public.receipts
  with check (( SELECT app.has_capability(receipts.organization_id, 'expense.create')));

-- received_invoices insert: member→received_invoice.create
alter policy received_invoices_insert on public.received_invoices
  with check ((( SELECT app.has_capability(received_invoices.organization_id, 'received_invoice.create')) AND (status = 'unconfirmed'::app.received_invoice_status) AND (source = 'upload'::text)));

-- received_invoices update: admin→received_invoice.manage
alter policy received_invoices_update on public.received_invoices
  using (( SELECT app.has_capability(received_invoices.organization_id, 'received_invoice.manage')))
  with check (( SELECT app.is_member(received_invoices.organization_id) AS is_member));

-- settlement_items select: view→expense.view_all
alter policy settlement_items_select on public.settlement_items
  using ((( SELECT app.has_capability(settlement_items.organization_id, 'expense.view_all')) OR (EXISTS ( SELECT 1
   FROM settlements s
  WHERE ((s.id = settlement_items.settlement_id) AND (s.member_id = ( SELECT app.current_member_id(settlement_items.organization_id) AS current_member_id)))))));

-- settlements select: view→expense.view_all
alter policy settlements_select on public.settlements
  using ((( SELECT app.has_capability(settlements.organization_id, 'expense.view_all')) OR (member_id = ( SELECT app.current_member_id(settlements.organization_id) AS current_member_id))));

-- withholding_slip_deliveries insert: admin→payslip.manage
alter policy withholding_slip_deliveries_insert on public.withholding_slip_deliveries
  with check ((( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payslip.manage')) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = withholding_slip_deliveries.member_id) AND (m.organization_id = withholding_slip_deliveries.organization_id))))));

-- withholding_slip_deliveries select: admin→payslip.manage
alter policy withholding_slip_deliveries_select on public.withholding_slip_deliveries
  using ((( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payslip.manage')) OR (member_id = ( SELECT app.current_member_id(withholding_slip_deliveries.organization_id) AS current_member_id))));

-- withholding_slip_deliveries update: admin→payslip.manage
alter policy withholding_slip_deliveries_update on public.withholding_slip_deliveries
  using (( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payslip.manage')))
  with check (( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payslip.manage')));

-- workflow_steps insert: owner→organization.manage
alter policy workflow_steps_insert on public.workflow_steps
  with check (( SELECT app.has_capability(workflow_steps.organization_id, 'organization.manage')));

-- workflow_steps update: owner→organization.manage
alter policy workflow_steps_update on public.workflow_steps
  using (( SELECT app.has_capability(workflow_steps.organization_id, 'organization.manage')))
  with check (( SELECT app.is_member(workflow_steps.organization_id) AS is_member));

-- workflows insert: owner→organization.manage
alter policy workflows_insert on public.workflows
  with check (( SELECT app.has_capability(workflows.organization_id, 'organization.manage')));

-- workflows update: owner→organization.manage
alter policy workflows_update on public.workflows
  using (( SELECT app.has_capability(workflows.organization_id, 'organization.manage')))
  with check (( SELECT app.is_member(workflows.organization_id) AS is_member));

-- year_end_adjustments insert: admin→payslip.manage
alter policy year_end_adjustments_insert on public.year_end_adjustments
  with check ((( SELECT app.has_capability(year_end_adjustments.organization_id, 'payslip.manage')) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = year_end_adjustments.member_id) AND (m.organization_id = year_end_adjustments.organization_id))))));

-- year_end_adjustments select: admin→payslip.manage
alter policy year_end_adjustments_select on public.year_end_adjustments
  using (( SELECT app.has_capability(year_end_adjustments.organization_id, 'payslip.manage')));

-- year_end_adjustments update: admin→payslip.manage
alter policy year_end_adjustments_update on public.year_end_adjustments
  using (( SELECT app.has_capability(year_end_adjustments.organization_id, 'payslip.manage')))
  with check ((( SELECT app.has_capability(year_end_adjustments.organization_id, 'payslip.manage')) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = year_end_adjustments.member_id) AND (m.organization_id = year_end_adjustments.organization_id))))));

-- year_end_submissions select: admin→payslip.manage
alter policy year_end_submissions_select on public.year_end_submissions
  using ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payslip.manage')) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))));

-- year_end_submissions update: admin→payslip.manage
alter policy year_end_submissions_update on public.year_end_submissions
  using ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payslip.manage')) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))))
  with check ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payslip.manage')) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))));

-- -----------------------------------------------------------------------------
-- 5-2. ストレージの追加ポリシー（011。storage スキーマがある Supabase だけ）
--      files_insert と同じ条件にする（何かを作れる人だけがファイルを置ける）
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage スキーマがないため、ストレージの追加ポリシーの置き換えをスキップします（Supabase 以外の環境）';
    return;
  end if;
  begin
    execute $sql$drop policy if exists documents_insert on storage.objects$sql$;
    execute $sql$
      create policy documents_insert on storage.objects
        for insert to authenticated
        with check (
          bucket_id = 'documents'
          and (
               (select app.has_capability(((storage.foldername(name))[1])::uuid, 'expense.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'invoice.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'received_invoice.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'performance.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'payslip.manage'))
          )
        )
    $sql$;
    raise notice 'ok  ストレージの追加ポリシー（has_capability）';
  exception when others then
    raise warning 'ストレージの追加ポリシーを置き換えられませんでした: %（管理画面の Storage から、上の条件で作り直してください）', sqlerrm;
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. 関数の置き換え（role_rank / has_role → has_capability）
--    本文はすべての migration を流した状態の定義そのまま。判定の行だけを置き換えている
-- -----------------------------------------------------------------------------

-- assign_invoice_number: 1 か所（admin→invoice.send。会社は inv.organization_id）
CREATE OR REPLACE FUNCTION app.assign_invoice_number(target_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  prefix     text;
  year_      integer;
  seq        integer;
  number_    text;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  -- 番号を付けるのは送信・予約の承認と同じ人（admin 以上）
  if not app.has_capability(inv.organization_id, 'invoice.send') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.invoice_number is not null then
    return jsonb_build_object('ok', true, 'invoice_number', inv.invoice_number, 'assigned', false);
  end if;

  if inv.status not in ('draft', 'pending_approval') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', inv.status);
  end if;

  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = inv.organization_id and key = 'invoice_number_prefix'), 'INV')
    into prefix;
  if prefix !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_prefix');
  end if;

  year_ := extract(year from inv.issue_date)::integer;
  seq := app.next_invoice_sequence(inv.organization_id, year_);
  number_ := prefix || '-' || year_ || '-' || lpad(seq::text, 4, '0');

  update public.invoices
     set invoice_number  = number_,
         sequence_number = seq,
         issue_year      = year_,
         updated_by      = auth.uid()
   where id = inv.id;

  return jsonb_build_object('ok', true, 'invoice_number', number_, 'assigned', true);
end;
$function$;

-- assign_payslip_number: 1 か所（admin→payslip.manage。会社は slip.organization_id）
CREATE OR REPLACE FUNCTION app.assign_payslip_number(target_payslip_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  prefix     text;
  seq        integer;
  number_    text;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(slip.organization_id, 'payslip.manage') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.slip_number is not null then
    return jsonb_build_object('ok', true, 'slip_number', slip.slip_number, 'assigned', false);
  end if;

  if slip.status not in ('draft', 'pending_approval') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', slip.status::text);
  end if;

  select coalesce(value #>> '{}', 'PAY') into prefix
    from public.organization_settings
   where organization_id = slip.organization_id and key = 'payslip_number_prefix';
  prefix := coalesce(nullif(btrim(coalesce(prefix, '')), ''), 'PAY');

  seq := app.next_invoice_sequence(slip.organization_id, slip.year, 'payslip');
  number_ := prefix || '-' || slip.year::text || '-' || lpad(seq::text, 4, '0');

  update public.payslips
     set slip_number     = number_,
         sequence_number = seq,
         issue_year      = slip.year,
         updated_by      = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'slip_number', number_, 'assigned', true);
end;
$function$;

-- begin_invoice_send: 1 か所（admin→invoice.send。会社は inv.organization_id）
CREATE OR REPLACE FUNCTION app.begin_invoice_send(target_invoice_id uuid, send_mode text, target_scheduled_at timestamp with time zone, target_recipients text[], target_pdf_file_id uuid, target_cc text[] DEFAULT '{}'::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(inv.organization_id, 'invoice.send') then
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
$function$;

-- begin_payslip_send: 1 か所（admin→payslip.manage。会社は slip.organization_id）
CREATE OR REPLACE FUNCTION app.begin_payslip_send(target_payslip_id uuid, target_recipients text[], target_pdf_file_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  clean      text[];
  address    text;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(slip.organization_id, 'payslip.manage') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status not in ('pending_approval', 'approved') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable',
                              'current_status', slip.status::text);
  end if;

  if target_pdf_file_id is null then
    return jsonb_build_object('ok', false, 'reason', 'pdf_required');
  end if;

  clean := '{}';
  foreach address in array coalesce(target_recipients, '{}') loop
    address := lower(btrim(address));
    if address = '' then continue; end if;
    if address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', address);
    end if;
    if not (address = any (clean)) then clean := array_append(clean, address); end if;
  end loop;

  if array_length(clean, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'recipient_required');
  end if;
  if array_length(clean, 1) > 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  update public.payslips
     set status        = 'sending',
         recipients    = clean,
         pdf_file_id   = target_pdf_file_id,
         approved_by   = coalesce(slip.approved_by, actor_id),
         approved_at   = coalesce(slip.approved_at, now()),
         send_attempts = slip.send_attempts + 1,
         last_send_attempt_at = now(),
         send_error    = null,
         updated_by    = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id, 'recipients', clean);
end;
$function$;

-- decide_expense: 1 か所（admin→expense.approve。会社は e.organization_id）
CREATE OR REPLACE FUNCTION app.decide_expense(target_expense_id uuid, decision app.approval_action, decision_comment text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(e.organization_id, 'expense.approve') then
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
$function$;

-- delete_bank_account: 1 か所（admin→master.manage。会社は acc.organization_id）
CREATE OR REPLACE FUNCTION app.delete_bank_account(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(acc.organization_id, 'master.manage') then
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
$function$;

-- delete_performance_day: 1 か所（admin→performance.manage。会社は day.organization_id）
CREATE OR REPLACE FUNCTION app.delete_performance_day(target_day_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  is_admin := app.has_capability(day.organization_id, 'performance.manage');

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
$function$;

-- delete_performance_master: 1 か所（admin→master.manage。会社は org）
CREATE OR REPLACE FUNCTION app.delete_performance_master(target_kind text, target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  org        uuid;
  removed    integer := 0;
  sites_gone integer := 0;
  remaining  integer;
begin
  if target_kind = 'site' then
    select organization_id into org from public.performance_sites
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'carrier' then
    select organization_id into org from public.performance_carriers
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'business' then
    select organization_id into org from public.performance_businesses
     where id = target_id and deleted_at is null
     for update;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;

  if org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not app.has_capability(org, 'master.manage') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  if target_kind = 'site' then
    delete from public.performance_entries
     where organization_id = org and site_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
    sites_gone := 1;
  elsif target_kind = 'carrier' then
    delete from public.performance_entries
     where organization_id = org and carrier_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where carrier_id = target_id and organization_id = org and deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  else
    -- 最後の 1 つは消さない（実績の画面が使えなくなるため）
    select count(*) into remaining from public.performance_businesses
     where organization_id = org and deleted_at is null and id <> target_id;
    if remaining = 0 then
      return jsonb_build_object('ok', false, 'reason', 'last_business');
    end if;

    delete from public.performance_entries e
     using public.performance_carriers c
     where e.organization_id = org and e.carrier_id = c.id and c.business_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites s
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
      from public.performance_carriers c
     where s.organization_id = org and s.carrier_id = c.id and c.business_id = target_id
       and s.deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where organization_id = org and business_id = target_id and deleted_at is null;

    update public.performance_businesses
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  end if;

  return jsonb_build_object('ok', true, 'deleted_entries', removed, 'deleted_sites', sites_gone);
end;
$function$;

-- discard_invoice: 1 か所（admin→invoice.send。会社は inv.organization_id）
CREATE OR REPLACE FUNCTION app.discard_invoice(target_invoice_id uuid, reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(inv.organization_id, 'invoice.send')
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
$function$;

-- discard_payslip: 1 か所（admin→payslip.manage。会社は slip.organization_id）
CREATE OR REPLACE FUNCTION app.discard_payslip(target_payslip_id uuid, reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(slip.organization_id, 'payslip.manage') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status in ('sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable',
                              'current_status', slip.status::text);
  end if;

  -- 訂正版がある元の明細は破棄しない（訂正版の方を直す・破棄する。038）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'has_correction',
                              'payslip_id', slip.superseded_by);
  end if;

  update public.payslips
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         updated_by     = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id,
                            'original_id', slip.corrects_payslip_id);
end;
$function$;

-- execute_settlement: 1 か所（admin→settlement.execute。会社は org_id）
CREATE OR REPLACE FUNCTION app.execute_settlement(target_member_id uuid, expense_ids uuid[], settlement_method text DEFAULT NULL::text, settlement_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(org_id, 'settlement.execute') then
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
$function$;

-- finish_invoice_send: 1 か所（admin→invoice.send。会社は inv.organization_id）
CREATE OR REPLACE FUNCTION app.finish_invoice_send(target_invoice_id uuid, succeeded boolean, failure_message text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    if actor_id is null or not app.has_capability(inv.organization_id, 'invoice.send') then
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
$function$;

-- record_invoice_payment: 1 か所（admin→invoice.send。会社は inv.organization_id）
CREATE OR REPLACE FUNCTION app.record_invoice_payment(target_invoice uuid, target_paid_on date, target_amount bigint, target_method text DEFAULT NULL::text, target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  inv         public.invoices%rowtype;
  actor_id    uuid;
  actor_role  app.member_role;
  paid_total  bigint;
  remaining   bigint;
  payment_id  uuid;
begin
  select * into inv from public.invoices where id = target_invoice;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(inv.organization_id, 'invoice.send') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_sent',
                              'current_status', inv.status::text);
  end if;

  if target_paid_on is null then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_required');
  end if;
  if target_paid_on > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_in_future');
  end if;

  if target_amount is null or target_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  end if;

  select coalesce(sum(amount), 0)::bigint into paid_total
    from public.invoice_payments
   where invoice_id = inv.id and voided_at is null;

  remaining := inv.total - paid_total;
  if target_amount > remaining then
    return jsonb_build_object('ok', false, 'reason', 'amount_exceeds_outstanding',
                              'remaining', remaining);
  end if;

  insert into public.invoice_payments
    (organization_id, invoice_id, paid_on, amount, method, note, created_by, updated_by)
  values
    (inv.organization_id, inv.id, target_paid_on, target_amount,
     nullif(btrim(coalesce(target_method, '')), ''),
     nullif(btrim(coalesce(target_note, '')), ''),
     auth.uid(), auth.uid())
  returning id into payment_id;

  return jsonb_build_object(
    'ok', true,
    'payment_id', payment_id,
    'remaining', remaining - target_amount
  );
end;
$function$;

-- recover_stuck_invoice: 1 か所（admin→invoice.send。会社は inv.organization_id）
CREATE OR REPLACE FUNCTION app.recover_stuck_invoice(target_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if actor_id is null or not app.has_capability(inv.organization_id, 'invoice.send') then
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
$function$;

-- register_partner_for_invoice: 1 か所（member→invoice.create。会社は target_organization_id）
CREATE OR REPLACE FUNCTION app.register_partner_for_invoice(target_organization_id uuid, partner_name text, partner_department text, partner_contact_name text, partner_honorific text, partner_category text, partner_email text, partner_cc text[], partner_payment_term_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(target_organization_id, 'invoice.create') then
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
$function$;

-- reverse_settlement: 1 か所（admin→settlement.execute。会社は s.organization_id）
CREATE OR REPLACE FUNCTION app.reverse_settlement(target_settlement_id uuid, reversal_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  if not app.has_capability(s.organization_id, 'settlement.execute') then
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
$function$;

-- save_invoice: 2 か所（member→invoice.create, admin→invoice.send。会社は p.organization_id）
CREATE OR REPLACE FUNCTION app.save_invoice(target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date, target_subject text, target_note text, target_items jsonb, target_send_mode text DEFAULT 'now'::text, target_send_at timestamp with time zone DEFAULT NULL::timestamp with time zone, target_bank_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(p.organization_id, 'invoice.create') then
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

  -- ── 新規：番号はまだ付けない（承認するときに付ける。034） ──────────
  if target_invoice_id is null then
    if target_bank_account_id is null then
      select * into bank from public.bank_accounts
       where organization_id = p.organization_id and deleted_at is null
       order by is_default desc, sort_order, created_at
       limit 1;
    end if;
    bank_id   := bank.id;
    bank_json := app.bank_snapshot(bank);

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, bank_account_id, bank_snapshot,
      recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, null, null, extract(year from target_issue_date)::integer,
      p.id, snapshot, bank_id, bank_json,
      default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号（付いていれば）は据え置き、承認・予約・PDF は取り消す ─
  else
    select * into inv from public.invoices where id = target_invoice_id for update;
    if not found or inv.organization_id <> p.organization_id then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    if inv.status not in ('pending_approval', 'approved', 'scheduled') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'current_status', inv.status);
    end if;
    -- 承認後の修正は承認者だけが行える（承認を取り消すことになるため）
    if inv.status <> 'pending_approval' and not app.has_capability(p.organization_id, 'invoice.send') then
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
           issue_year       = case when inv.invoice_number is null
                                   then extract(year from target_issue_date)::integer
                                   else inv.issue_year end,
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
$function$;

-- save_payslip: 1 か所（admin→payslip.manage。会社は org）
CREATE OR REPLACE FUNCTION app.save_payslip(target_payslip_id uuid, target_member_id uuid, target_kind text, target_year integer, target_month integer, target_pay_date date, target_note text, target_items jsonb, target_attendance jsonb DEFAULT '{}'::jsonb, target_tax_rate integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  taxable_    boolean;
  category_   text;
  earnings    bigint := 0;
  taxable_sum bigint := 0;
  deduction   bigint := 0;
  ctax        bigint := 0;
  gross       bigint := 0;
  rounding    text;
  attendance_ jsonb;
  att_key     text;
  att_value   jsonb;
  reg_number  text;
  trade       text;
  snapshot    jsonb;
  number_     text;
  new_id      uuid;
  created     boolean := false;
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
  if not app.has_capability(org, 'payslip.manage') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_kind not in ('salary', 'contract', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  -- 賞与は会社設定でオンにした会社だけ（オプション）
  if target_kind = 'bonus' and coalesce((
       select value #>> '{}' from public.organization_settings
        where organization_id = org and key = 'payroll_bonus_enabled'), 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'reason', 'bonus_disabled');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  -- 勤怠は給与明細書だけ。決まった項目に 0〜999.9 の数だけ
  attendance_ := coalesce(target_attendance, '{}'::jsonb);
  if jsonb_typeof(attendance_) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  if target_kind <> 'salary' and attendance_ <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
  end if;
  for att_key, att_value in select * from jsonb_each(attendance_) loop
    if att_key not in ('work_days', 'absence_days', 'paid_leave_days', 'work_hours',
                       'overtime_hours', 'late_night_hours', 'holiday_hours')
       or jsonb_typeof(att_value) <> 'number'
       or (att_value #>> '{}')::numeric < 0
       or (att_value #>> '{}')::numeric > 999.9
       or (att_value #>> '{}')::numeric <> round((att_value #>> '{}')::numeric, 2) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_attendance');
    end if;
  end loop;

  -- 消費税率は業務委託だけ（10 / 8。載せないなら null）
  if target_tax_rate is not null and (target_kind <> 'contract' or target_tax_rate not in (8, 10)) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_tax_rate');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if item ? 'taxable' and jsonb_typeof(item -> 'taxable') <> 'boolean' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    taxable_ := coalesce((item ->> 'taxable')::boolean, true);

    -- 行の種類（041）。無ければ null（名前から推し量る古い行と同じ扱い）
    if item ? 'category' and jsonb_typeof(item -> 'category') not in ('string', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    category_ := nullif(item ->> 'category', '');
    if category_ is not null and not (
         (section_ = 'earning' and category_ in ('pay', 'commute', 'reimburse', 'year_end'))
      or (section_ = 'deduction' and category_ in ('social', 'income_tax', 'resident_tax', 'year_end', 'other'))
    ) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if section_ = 'earning' then
      earnings := earnings + amount_;
      if taxable_ then taxable_sum := taxable_sum + amount_; end if;
    else
      deduction := deduction + amount_;
    end if;
  end loop;

  -- 業務委託の消費税（税抜の報酬の合計に 1 回だけ。端数は請求書と同じ）
  if target_tax_rate is not null then
    select coalesce((select value #>> '{}' from public.organization_settings
                      where organization_id = org and key = 'tax_round'), 'round')
      into rounding;
    if rounding not in ('ceil', 'floor', 'round') then
      rounding := 'round';
    end if;
    ctax := app.round_div(taxable_sum * target_tax_rate, 100, rounding);
  end if;
  gross := earnings + ctax;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- 宛名（業務委託は屋号と登録番号も）。渡した時点の内容を凍結する
  if target_kind = 'contract' then
    select p.registration_number, p.trade_name into reg_number, trade
      from public.member_payroll_profiles p
     where p.organization_id = org and p.member_id = target_member_id;
  end if;
  snapshot := jsonb_build_object(
    'name', coalesce(m.display_name, m.invited_email),
    'email', m.invited_email,
    'employee_code', m.employee_code
  );
  if reg_number is not null then snapshot := snapshot || jsonb_build_object('registration_number', reg_number); end if;
  if trade is not null then snapshot := snapshot || jsonb_build_object('trade_name', trade); end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id            = target_member_id,
           kind                 = kind_,
           year                 = target_year,
           month                = target_month,
           issue_year           = case when slip.slip_number is null then target_year else slip.issue_year end,
           pay_date             = target_pay_date,
           recipient_snapshot   = snapshot,
           gross_total          = gross,
           deduction_total      = deduction,
           net_total            = gross - deduction,
           attendance           = attendance_,
           taxable_total        = taxable_sum,
           consumption_tax_rate = target_tax_rate,
           consumption_tax      = ctax,
           note                 = nullif(btrim(coalesce(target_note, '')), ''),
           recipients           = case when array_length(slip.recipients, 1) is null
                                       then array[m.invited_email] else slip.recipients end,
           status               = 'pending_approval',
           updated_by           = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る（番号はまだ付けない。送るときに付ける。034） ──────
    created := true;
    number_ := null;

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total,
      attendance, taxable_total, consumption_tax_rate, consumption_tax,
      note, recipients, status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      null, null, target_year, snapshot,
      gross, deduction, gross - deduction,
      attendance_, taxable_sum, target_tax_rate, ctax,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable, category)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint,
      case when item ->> 'section' = 'earning' then coalesce((item ->> 'taxable')::boolean, true) else true end,
      nullif(item ->> 'category', '')
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction,
    'consumption_tax', ctax
  );
end;
$function$;

-- save_performance_day: 2 か所（member→performance.create, admin→performance.manage。会社は org）
CREATE OR REPLACE FUNCTION app.save_performance_day(target_day_id uuid, target_member_id uuid, target_work_date date, target_worked boolean, target_note text, target_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  n_extra1 integer; n_extra2 integer; n_extra3 integer; n_extra4 integer;
  created    boolean;
  use_client boolean;
  v_client_id uuid;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  -- 会社設定: 実績にクライアント（発注元）を記録するか（既定は記録しない）
  use_client := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                           where organization_id = org and key = 'performance_client_enabled'), false);

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  is_admin := app.has_capability(org, 'performance.manage');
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

    -- クライアントは会社設定で使う会社だけ必須（028）。使わない会社では受け取っても保存しない
    if use_client then
      if nullif(entry ->> 'client_id', '') is null then
        return jsonb_build_object('ok', false, 'reason', 'client_required', 'index', idx);
      end if;
      select * into v_client from public.partners
       where id = (entry ->> 'client_id')::uuid
         and organization_id = org
         and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
      end if;
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
      n_extra1 := coalesce((entry ->> 'extra1')::integer, 0);
      n_extra2 := coalesce((entry ->> 'extra2')::integer, 0);
      n_extra3 := coalesce((entry ->> 'extra3')::integer, 0);
      n_extra4 := coalesce((entry ->> 'extra4')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999
    or n_extra1 not between 0 and 999 or n_extra2 not between 0 and 999 or n_extra3 not between 0 and 999 or n_extra4 not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0)
    or (not v_carrier.uses_extra1 and n_extra1 > 0)
    or (not v_carrier.uses_extra2 and n_extra2 > 0)
    or (not v_carrier.uses_extra3 and n_extra3 > 0)
    or (not v_carrier.uses_extra4 and n_extra4 > 0) then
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
      extra1_count, extra2_count, extra3_count, extra4_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      case when use_client then nullif(entry ->> 'client_id', '')::uuid end,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      coalesce((entry ->> 'extra1')::integer, 0),
      coalesce((entry ->> 'extra2')::integer, 0),
      coalesce((entry ->> 'extra3')::integer, 0),
      coalesce((entry ->> 'extra4')::integer, 0),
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
$function$;

-- save_transport_expenses: 2 か所（member→expense.create, admin→expense.approve。会社は org）
CREATE OR REPLACE FUNCTION app.save_transport_expenses(target_member_id uuid, target_rows jsonb, target_submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m            public.organization_members%rowtype;
  org          uuid;
  actor_id     uuid;
  actor_role   app.member_role;
  is_admin     boolean;
  category     public.expense_categories%rowtype;
  category_code text;
  row_         jsonb;
  used_on_     date;
  amount_      bigint;
  site_id_     uuid;
  site         public.performance_sites%rowtype;
  destination_ text;
  route_       text;
  round_trip_  boolean;
  existing     public.expenses%rowtype;
  new_status   app.expense_status;
  saved        integer := 0;
  cleared      integer := 0;
  skipped      integer := 0;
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
  if not app.has_capability(org, 'expense.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.has_capability(org, 'expense.approve');

  -- 他人の立替を入れられるのは管理者だけ
  if actor_id <> target_member_id and not is_admin then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- 交通費に使う勘定科目は会社設定で決める（会社ごとに科目の作りが違うため）
  select coalesce(value #>> '{}', 'travel') into category_code
    from public.organization_settings
   where organization_id = org and key = 'transport_category_code';
  category_code := coalesce(category_code, 'travel');

  select * into category from public.expense_categories
   where organization_id = org and code = category_code and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'transport_category_missing',
                              'code', category_code);
  end if;

  new_status := case when target_submit then 'submitted' else 'draft' end;

  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    used_on_ := (row_ ->> 'used_on')::date;
    if used_on_ is null then
      return jsonb_build_object('ok', false, 'reason', 'date_required');
    end if;

    amount_      := coalesce((row_ ->> 'amount')::bigint, 0);
    site_id_     := nullif(row_ ->> 'site_id', '')::uuid;
    route_       := nullif(btrim(coalesce(row_ ->> 'route', '')), '');
    destination_ := nullif(btrim(coalesce(row_ ->> 'destination', '')), '');
    round_trip_  := coalesce((row_ ->> 'round_trip')::boolean, false);

    -- 現場を選んだときは、その時点の名前を焼き付ける。
    -- マスタを改名しても、過去の交通費の根拠は変わらないようにするため。
    if site_id_ is not null then
      select * into site from public.performance_sites
       where id = site_id_ and organization_id = org and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'site_not_found');
      end if;
      destination_ := coalesce(destination_, site.name);
    end if;

    select * into existing from public.expenses
     where organization_id = org
       and payer_member_id = target_member_id
       and used_on = used_on_
       and is_transport
       and deleted_at is null
     order by created_at
     limit 1
     for update;

    if found then
      -- 申請より先に進んだ行には触れない
      if existing.status not in ('draft', 'returned') then
        skipped := skipped + 1;
        continue;
      end if;

      if amount_ <= 0 then
        update public.expenses
           set deleted_at = now(), updated_by = auth.uid()
         where id = existing.id;
        cleared := cleared + 1;
        continue;
      end if;

      update public.expenses
         set amount                = amount_,
             category_id           = category.id,
             transport_site_id     = site_id_,
             transport_destination = destination_,
             transport_route       = route_,
             transport_round_trip  = round_trip_,
             description           = coalesce(destination_, route_, '交通費'),
             status                = new_status,
             submitted_at          = case when target_submit then now() else existing.submitted_at end,
             updated_by            = auth.uid()
       where id = existing.id;
      saved := saved + 1;
      continue;
    end if;

    -- 金額が無い日は、そもそも作らない
    if amount_ <= 0 then
      continue;
    end if;

    insert into public.expenses (
      organization_id, payer_member_id, used_on, category_id, amount,
      tax_rate_type, payment_method, description,
      has_receipt, is_transport,
      transport_site_id, transport_destination, transport_route, transport_round_trip,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_,
      new_status, case when target_submit then now() else null end,
      auth.uid(), auth.uid()
    );
    saved := saved + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'saved', saved,
    'cleared', cleared,
    'skipped', skipped,
    'submitted', target_submit
  );
end;
$function$;

-- set_default_bank_account: 1 か所（admin→master.manage。会社は acc.organization_id）
CREATE OR REPLACE FUNCTION app.set_default_bank_account(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if actor_id is null or not app.has_capability(acc.organization_id, 'master.manage') then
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
$function$;

-- set_submission_exception: 2 か所（member→performance.create, admin→performance.manage。会社は org）
CREATE OR REPLACE FUNCTION app.set_submission_exception(target_member_id uuid, target_work_date date, target_is_required boolean, target_note text, target_clear boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 他人の予定を触れるのは管理者だけ
  if actor_id <> target_member_id
     and not app.has_capability(org, 'performance.manage') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;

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
$function$;

-- set_submission_schedule: 2 か所（member→performance.create, admin→performance.manage。会社は org）
CREATE OR REPLACE FUNCTION app.set_submission_schedule(target_member_id uuid, target_year integer, target_month integer, target_dates date[], target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m             public.organization_members%rowtype;
  org           uuid;
  actor_id      uuid;
  actor_role    app.member_role;
  month_start   date;
  month_end     date;
  setting       public.performance_submission_settings%rowtype;
  weekday_names text[] := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  chosen        date[];
  day_          date;
  wants         boolean;
  weekday_due   boolean;
  clean_note    text;
  required_days integer := 0;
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
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if actor_id <> target_member_id
     and not app.has_capability(org, 'performance.manage') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  month_start := make_date(target_year, target_month, 1);
  month_end   := (month_start + interval '1 month' - interval '1 day')::date;

  -- その月の日付だけを残し、重複を除く
  select coalesce(array_agg(distinct d), '{}'::date[]) into chosen
    from unnest(coalesce(target_dates, '{}'::date[])) as d
   where d between month_start and month_end;

  select * into setting from public.performance_submission_settings
   where organization_id = org and member_id = target_member_id;

  clean_note := nullif(btrim(coalesce(target_note, '')), '');

  for day_ in select generate_series(month_start, month_end, interval '1 day')::date loop
    wants := day_ = any (chosen);

    -- 曜日の設定でもともと対象になる日か
    weekday_due := setting.id is not null
                   and setting.is_required
                   and not coalesce(setting.uses_schedule, false)
                   and weekday_names[extract(isodow from day_)::integer] = any (setting.weekdays);

    if wants then
      required_days := required_days + 1;

      update public.performance_submission_exceptions
         set is_required = true,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, true, clean_note, auth.uid(), auth.uid());
      end if;

    elsif weekday_due then
      -- 曜日では対象になる日だが、予定から外れた。明示的に「対象外」を残す
      update public.performance_submission_exceptions
         set is_required = false,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, false, clean_note, auth.uid(), auth.uid());
      end if;

    else
      -- もともと対象でない日。行を残す意味がないので取り消す
      update public.performance_submission_exceptions
         set deleted_at = now(), updated_by = auth.uid()
       where organization_id = org and member_id = target_member_id
         and work_date = day_ and deleted_at is null;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', target_year,
    'month', target_month,
    'required_days', required_days
  );
end;
$function$;

-- set_submission_setting: 1 か所（admin→performance.manage。会社は org）
CREATE OR REPLACE FUNCTION app.set_submission_setting(target_member_id uuid, target_is_required boolean, target_weekdays text[], target_note text, target_uses_schedule boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(org, 'performance.manage') then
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

  -- 出勤予定で決める人は曜日を見ないが、表の制約（曜日が 1 つ以上）があるため
  -- 既定の毎日を入れておく。画面でも「曜日は使わない」と出す。
  if target_uses_schedule and array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  -- 対象にするなら曜日が 1 つ以上必要。外すなら is_required を false にする。
  if target_is_required and array_length(clean_days, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'weekdays_required');
  end if;
  if array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  insert into public.performance_submission_settings
    (organization_id, member_id, is_required, weekdays, uses_schedule, note, created_by, updated_by)
  values
    (org, target_member_id, coalesce(target_is_required, true), clean_days,
     coalesce(target_uses_schedule, false),
     nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
  on conflict (organization_id, member_id) do update
    set is_required   = excluded.is_required,
        weekdays      = excluded.weekdays,
        uses_schedule = excluded.uses_schedule,
        note          = excluded.note,
        updated_by    = auth.uid()
  returning id into setting_id;

  return jsonb_build_object('ok', true, 'setting_id', setting_id);
end;
$function$;

-- start_payslip_correction: 1 か所（admin→payslip.manage。会社は slip.organization_id）
CREATE OR REPLACE FUNCTION app.start_payslip_correction(target_payslip_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  new_id     uuid := gen_random_uuid();
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(slip.organization_id, 'payslip.manage') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 給与明細書・賞与明細書だけ（支払明細書は破棄して作り直す）
  if slip.kind not in ('salary', 'bonus') then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable_kind');
  end if;
  if slip.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'not_correctable',
                              'current_status', slip.status::text);
  end if;
  -- すでに訂正版がある（作りかけ・送信済みのどちらでも）
  if slip.superseded_by is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_corrected',
                              'payslip_id', slip.superseded_by);
  end if;

  -- 先に元の明細を「いまの明細」から外す（1 人 1 月 1 枚の一意インデックスのため）
  update public.payslips set superseded_by = new_id, updated_by = auth.uid() where id = slip.id;

  insert into public.payslips (
    organization_id, id, member_id, kind, year, month, pay_date,
    slip_number, sequence_number, issue_year, recipient_snapshot,
    gross_total, deduction_total, net_total,
    attendance, taxable_total, consumption_tax_rate, consumption_tax,
    note, recipients, status, corrects_payslip_id, created_by, updated_by
  ) values (
    slip.organization_id, new_id, slip.member_id, slip.kind, slip.year, slip.month, slip.pay_date,
    null, null, slip.year, slip.recipient_snapshot,
    slip.gross_total, slip.deduction_total, slip.net_total,
    slip.attendance, slip.taxable_total, slip.consumption_tax_rate, slip.consumption_tax,
    slip.note, slip.recipients, 'pending_approval', slip.id, auth.uid(), auth.uid()
  );

  insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount, taxable, category)
  select organization_id, new_id, line_no, section, name, amount, taxable, category
    from public.payslip_items
   where payslip_id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', new_id, 'original_id', slip.id);
end;
$function$;

-- unlink_line_account: 1 か所（admin→line.manage。会社は row_.organization_id）
CREATE OR REPLACE FUNCTION app.unlink_line_account(target_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  row_       public.line_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into row_ from public.line_accounts where member_id = target_member_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_linked');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(row_.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 本人は自分の分を、admin 以上は全員分を外せる
  if actor_id <> target_member_id
     and not app.has_capability(row_.organization_id, 'line.manage') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  update public.line_accounts
     set line_user_id         = null,
         status               = 'unlinked',
         unlinked_at          = now(),
         link_code            = null,
         link_code_expires_at = null,
         updated_by           = auth.uid()
   where id = row_.id;

  return jsonb_build_object('ok', true);
end;
$function$;

-- void_invoice_payment: 1 か所（admin→invoice.send。会社は pay.organization_id）
CREATE OR REPLACE FUNCTION app.void_invoice_payment(target_payment uuid, target_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  pay        public.invoice_payments%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  reason     text;
begin
  select * into pay from public.invoice_payments where id = target_payment;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(pay.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(pay.organization_id, 'invoice.send') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if pay.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'payment_already_voided');
  end if;

  reason := nullif(btrim(coalesce(target_reason, '')), '');
  if reason is null then
    return jsonb_build_object('ok', false, 'reason', 'void_reason_required');
  end if;

  update public.invoice_payments
     set voided_at   = now(),
         voided_by   = actor_id,
         void_reason = reason,
         updated_by  = auth.uid()
   where id = pay.id;

  return jsonb_build_object('ok', true, 'payment_id', pay.id);
end;
$function$;

-- ═══════════════════════════════════════════════════════════════════════
-- 044_transport_note_and_member_kana.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 044. 交通費の備考と、メンバーのよみがな（2026-11-03）
--
-- 【利用者の指示 2026-11-03】
--   「交通費の欄に備考欄をつけたしイレギュラーを書き込めるようにする」
--   「実績一覧で全体を個別表示しているが生産性の高順とあいうえお順など切り替えれるようにする」
--
-- 1. 交通費の備考
--    経費の note（備考）をそのまま使う（交通費も経費の 1 行のため。新しい列は作らない）。
--    app.save_transport_expenses が行ごとの note を受け取る（200 文字まで）。
--    行に note のキーが無いとき（実績の登録から保存するとき）は、入っている備考を変えない。
--    本文は 043 の定義そのまま（has_capability の判定を含む）。備考の行だけを足した。
--
-- 2. メンバーのよみがな（display_name_kana）
--    あいうえお順に並べるため。漢字の名前は、文字の並びだけでは読みの順にならない。
--    直すのはメンバーの表示名と同じくオーナー（organization_members の update の RLS）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.organization_members
  add column if not exists display_name_kana text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organization_members_display_name_kana_length') then
    alter table public.organization_members
      add constraint organization_members_display_name_kana_length
      check (display_name_kana is null or (btrim(display_name_kana) <> '' and char_length(display_name_kana) <= 50));
  end if;
end;
$$;

comment on column public.organization_members.display_name_kana is
  'よみがな（044）。実績の社員別などを、あいうえお順に並べるときに使う。';

-- -----------------------------------------------------------------------------
-- 交通費の備考
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.save_transport_expenses(target_member_id uuid, target_rows jsonb, target_submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m            public.organization_members%rowtype;
  org          uuid;
  actor_id     uuid;
  actor_role   app.member_role;
  is_admin     boolean;
  category     public.expense_categories%rowtype;
  category_code text;
  row_         jsonb;
  used_on_     date;
  amount_      bigint;
  site_id_     uuid;
  site         public.performance_sites%rowtype;
  destination_ text;
  route_       text;
  round_trip_  boolean;
  note_        text;
  has_note     boolean;
  existing     public.expenses%rowtype;
  new_status   app.expense_status;
  saved        integer := 0;
  cleared      integer := 0;
  skipped      integer := 0;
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
  if not app.has_capability(org, 'expense.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.has_capability(org, 'expense.approve');

  -- 他人の立替を入れられるのは管理者だけ
  if actor_id <> target_member_id and not is_admin then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- 交通費に使う勘定科目は会社設定で決める（会社ごとに科目の作りが違うため）
  select coalesce(value #>> '{}', 'travel') into category_code
    from public.organization_settings
   where organization_id = org and key = 'transport_category_code';
  category_code := coalesce(category_code, 'travel');

  select * into category from public.expense_categories
   where organization_id = org and code = category_code and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'transport_category_missing',
                              'code', category_code);
  end if;

  new_status := case when target_submit then 'submitted' else 'draft' end;

  -- 備考の長さは、1 行も書く前にまとめて確かめる（途中の行まで保存されて止まることが無いように。044）
  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    note_ := nullif(btrim(coalesce(row_ ->> 'note', '')), '');
    if note_ is not null and char_length(note_) > 200 then
      return jsonb_build_object('ok', false, 'reason', 'note_too_long', 'used_on', row_ ->> 'used_on');
    end if;
  end loop;

  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    used_on_ := (row_ ->> 'used_on')::date;
    if used_on_ is null then
      return jsonb_build_object('ok', false, 'reason', 'date_required');
    end if;

    amount_      := coalesce((row_ ->> 'amount')::bigint, 0);
    site_id_     := nullif(row_ ->> 'site_id', '')::uuid;
    route_       := nullif(btrim(coalesce(row_ ->> 'route', '')), '');
    destination_ := nullif(btrim(coalesce(row_ ->> 'destination', '')), '');
    round_trip_  := coalesce((row_ ->> 'round_trip')::boolean, false);
    -- 備考（いつもと違う日の事情。044）。キーが無いとき（実績の登録から保存するとき）は、入っている備考を変えない
    has_note     := row_ ? 'note';
    note_        := nullif(btrim(coalesce(row_ ->> 'note', '')), '');

    -- 現場を選んだときは、その時点の名前を焼き付ける。
    -- マスタを改名しても、過去の交通費の根拠は変わらないようにするため。
    if site_id_ is not null then
      select * into site from public.performance_sites
       where id = site_id_ and organization_id = org and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'site_not_found');
      end if;
      destination_ := coalesce(destination_, site.name);
    end if;

    select * into existing from public.expenses
     where organization_id = org
       and payer_member_id = target_member_id
       and used_on = used_on_
       and is_transport
       and deleted_at is null
     order by created_at
     limit 1
     for update;

    if found then
      -- 申請より先に進んだ行には触れない
      if existing.status not in ('draft', 'returned') then
        skipped := skipped + 1;
        continue;
      end if;

      if amount_ <= 0 then
        update public.expenses
           set deleted_at = now(), updated_by = auth.uid()
         where id = existing.id;
        cleared := cleared + 1;
        continue;
      end if;

      update public.expenses
         set amount                = amount_,
             category_id           = category.id,
             transport_site_id     = site_id_,
             transport_destination = destination_,
             transport_route       = route_,
             transport_round_trip  = round_trip_,
             note                  = case when has_note then note_ else existing.note end,
             description           = coalesce(destination_, route_, '交通費'),
             status                = new_status,
             submitted_at          = case when target_submit then now() else existing.submitted_at end,
             updated_by            = auth.uid()
       where id = existing.id;
      saved := saved + 1;
      continue;
    end if;

    -- 金額が無い日は、そもそも作らない
    if amount_ <= 0 then
      continue;
    end if;

    insert into public.expenses (
      organization_id, payer_member_id, used_on, category_id, amount,
      tax_rate_type, payment_method, description,
      has_receipt, is_transport,
      transport_site_id, transport_destination, transport_route, transport_round_trip, note,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_, note_,
      new_status, case when target_submit then now() else null end,
      auth.uid(), auth.uid()
    );
    saved := saved + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'saved', saved,
    'cleared', cleared,
    'skipped', skipped,
    'submitted', target_submit
  );
end;
$function$;

-- ═══════════════════════════════════════════════════════════════════════
-- 045_standard_roles_member_owner.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 045. 標準のロールをメンバーとオーナーの 2 つにする。給与明細はオーナーだけ（2026-11-08）
--
-- 【利用者の指示 2026-11-08】
--   「標準のメンバーロールをメンバーとオーナーのみにしてください。
--    そこから各社でカスタマイズをお願いする方がいい気がします」
--   「給与明細の閲覧はオーナーのみにしてください」（本人は自分の分を見られる、を確認済み）
--
-- 1. 給与明細（payslip.manage: 作る・送る・全員分を見る）の既定を owner だけにする
--    本人が自分の分を見るのは今までどおり（payslips の RLS。025 / 027）。
--    役職（有料オプション。ADR 0030）で給与の担当を付けることはできる。
--
-- 2. 今いる「管理者」「閲覧のみ」の人を移す
--    - 役職の鍵がある会社: 同じことができる役職を作って付ける（給与明細は外す）。
--      誰の権限も、給与明細のほかは変わらない
--        管理者   → 役職「管理者」: 会社設定と給与明細のほかのすべて
--        閲覧のみ → 役職「閲覧のみ」: 経費・請求書・実績の全員分を見る
--    - 鍵の無い会社: メンバーにする（承認・精算などはオーナーが行う。必要ならオーナーにする）
--    移したことは監査ログに残す（member.role_migrated。操作した人は空 = 仕組みの変更）。
--
-- 3. 画面・API から「管理者」「閲覧のみ」を付けられないようにする（トリガ app.guard_standard_roles）
--    鍵の無い会社が、API から admin を付けて有料の「役職」と同じことをするのを止めるため
--    （会社設定のスイッチをやめて鍵にしたのと同じ理由。ADR 0025・0030）。
--    DB の管理者（SQL Editor・2 社目の立ち上げ・検証データ）は今までどおり付けられる。
--    admin / viewer の値そのものは残す（enum を変えると、全ポリシー・関数を作り直すことになるため）。
--
-- 何度流しても同じ結果になるように書く（2 回目は移す人がいないので何もしない）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 既定の権限: 給与明細はオーナーだけ
-- -----------------------------------------------------------------------------

create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all')
      then role in ('viewer', 'admin', 'owner')
    when cap in ('expense.create', 'invoice.create', 'received_invoice.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    -- 会社設定と、給与明細（作る・送る・全員分を見る）はオーナーだけ（045）
    when cap in ('organization.manage', 'payslip.manage')
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- -----------------------------------------------------------------------------
-- 2. 今いる「管理者」「閲覧のみ」の人を移す
-- -----------------------------------------------------------------------------

do $$
declare
  org         record;
  admin_role  uuid;
  viewer_role uuid;
  role_name   text;
  moved       record;
begin
  for org in
    select distinct organization_id
      from public.organization_members
     where role in ('admin', 'viewer')
  loop
    admin_role := null;
    viewer_role := null;

    if app.has_feature(org.organization_id, 'custom_roles') then
      -- 管理者と同じことができる役職（会社設定・給与明細のほか）
      if exists (select 1 from public.organization_members
                  where organization_id = org.organization_id and role = 'admin') then
        role_name := '管理者';
        if exists (select 1 from public.organization_roles
                    where organization_id = org.organization_id and name = role_name) then
          role_name := '管理者（標準から移行）';
        end if;
        insert into public.organization_roles (organization_id, name, capabilities, sort_order)
        values (
          org.organization_id,
          role_name,
          array(
            select cap from unnest(app.capabilities_all()) as cap
             where cap not in ('organization.manage', 'payslip.manage')
          ),
          coalesce((select max(sort_order) + 10 from public.organization_roles
                     where organization_id = org.organization_id), 10)
        )
        returning id into admin_role;
      end if;

      -- 閲覧のみと同じことができる役職（経費・請求書・実績の全員分を見る）
      if exists (select 1 from public.organization_members
                  where organization_id = org.organization_id and role = 'viewer') then
        role_name := '閲覧のみ';
        if exists (select 1 from public.organization_roles
                    where organization_id = org.organization_id and name = role_name) then
          role_name := '閲覧のみ（標準から移行）';
        end if;
        insert into public.organization_roles (organization_id, name, capabilities, sort_order)
        values (
          org.organization_id,
          role_name,
          array['expense.view_all', 'invoice.view_all', 'performance.view_all']::text[],
          coalesce((select max(sort_order) + 10 from public.organization_roles
                     where organization_id = org.organization_id), 10)
        )
        returning id into viewer_role;
      end if;
    end if;

    for moved in
      update public.organization_members m
         set role = 'member',
             custom_role_id = case m.role when 'admin' then admin_role when 'viewer' then viewer_role end
        from (select id, role as old_role from public.organization_members
               where organization_id = org.organization_id and role in ('admin', 'viewer')) old
       where m.id = old.id
      returning m.id, m.organization_id, old.old_role, m.custom_role_id
    loop
      insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
      values (
        moved.organization_id,
        null,
        'member.role_migrated',
        'organization_member',
        moved.id::text,
        jsonb_build_object('role', moved.old_role, 'custom_role_id', null),
        jsonb_build_object('role', 'member', 'custom_role_id', moved.custom_role_id,
                           'reason', '標準のロールをメンバーとオーナーの 2 つにした（045）')
      );
    end loop;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. 画面・API から「管理者」「閲覧のみ」を付けられないようにする
-- -----------------------------------------------------------------------------

create or replace function app.guard_standard_roles()
returns trigger
language plpgsql
as $$
begin
  -- 画面・API（authenticated）からだけ止める。DB の管理者（SQL Editor など）は今までどおり
  if current_user = 'authenticated'
     and new.role in ('admin', 'viewer')
     and (tg_op = 'INSERT' or new.role is distinct from old.role) then
    raise exception '標準のロールは「メンバー」と「オーナー」です。その間の権限は「役職」で作ってください。'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists organization_members_standard_roles on public.organization_members;
create trigger organization_members_standard_roles
  before insert or update of role on public.organization_members
  for each row execute function app.guard_standard_roles();

comment on function app.guard_standard_roles() is
  '標準のロールはメンバーとオーナーの 2 つ（045・ADR 0031）。画面・API から admin / viewer を付けさせない。';

-- ═══════════════════════════════════════════════════════════════════════
-- 046_custom_roles_standard.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 046. 役職を標準の機能にする（鍵をやめる。2026-11-09）
--
-- 【利用者の指示 2026-11-09】
--   「役職は鍵にはしません。基本に組み込み各自編集にします」
--   （前段: 「基本的に全顧客それぞれの役職オプションを構築する必要があると見ています」）
--
-- 043 では、役職（organization_roles）は鍵 custom_roles のある会社だけで効いた。
-- これを、どの会社でもオーナーが作れて、付けた役職がそのまま効くようにする。
--   - app.has_capability: 役職を付けた人は、鍵の有無にかかわらず役職で決める
--   - organization_roles の作る・直す: 鍵の条件を外す（オーナーだけ、は残す）
--
-- 鍵の仕組み（organization_licenses・app.has_feature）は残す。今は鍵で出し分ける機能は無いが、
-- これから有料の機能を作るときに使うため（ADR 0030 の 1）。入っている鍵の行もそのまま。
-- 何度流しても同じ結果になる。
-- =============================================================================

create or replace function app.has_capability(org uuid, cap text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
      left join public.organization_roles r
        on r.organization_id = m.organization_id
       and r.id = m.custom_role_id
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
       and case
             when m.role = 'owner' then true
             -- 役職を付けた人は役職で決める（046 で鍵の条件を外した）。止めた役職は何もできない
             when m.custom_role_id is not null
               then coalesce(r.is_active and app.role_grants(r.capabilities, cap), false)
             else app.capability_default(m.role, cap)
           end
  );
$$;

comment on function app.has_capability is
  '呼び出し元がその会社でその操作をしてよいか（043・046）。owner は常に可。役職があれば役職で、それ以外はロールの既定で決める。';

revoke execute on function app.has_capability(uuid, text) from public;
grant execute on function app.has_capability(uuid, text) to authenticated;

-- 作る・直すのはオーナーだけ（鍵の条件は外す）
drop policy if exists organization_roles_insert on public.organization_roles;
create policy organization_roles_insert on public.organization_roles
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'owner')));

drop policy if exists organization_roles_update on public.organization_roles;
create policy organization_roles_update on public.organization_roles
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  -- 書き換えた後の行でも同じ条件（organization_id を書き換えて、自分がオーナーでない会社へ移させない）
  with check ((select app.has_role(organization_id, 'owner')));

-- ═══════════════════════════════════════════════════════════════════════
-- 047_split_capabilities.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 047. できること（Capability）を 17 → 28 に分ける（2026-11-09。ADR 0032）
--
-- 【利用者の指示 2026-11-09】
--   「役職は鍵にはしません。基本に組み込み各自編集にします」（046）
--   「なので操作を細かく分ける必要があると思います」→ 28 項目の案に「それで良いです、進めてください」
--
-- 各社が自分で役職を作るため、性格の違う操作を別々に付けられるようにする。
--
--   分けたもの（左が今までの項目）
--     expense.approve    → expense.approve（承認・差し戻し・却下） ＋ expense.proxy（ほかの人の経費・交通費を代わりに入れる）
--     invoice.send       → invoice.send（承認・送信・予約・破棄） ＋ invoice.payment（入金の記録・取り消し） ＋ email.view（メール送信の記録）
--     performance.manage → performance.proxy（代わりに登録・過去の修正・削除） ＋ performance.submission（提出設定・全員の出勤予定・対象外の日）
--     payslip.manage     → payslip.manage（作る・送る・訂正・破棄） ＋ payslip.view_all（全員分を見る）
--                          ＋ payroll.profile（人ごとの給与設定） ＋ payroll.year_end（年末調整・源泉徴収票の交付）
--     master.manage      → master.partners（取引先・支払条件） ＋ master.expense（経費の分類・部門）
--                          ＋ master.bank（会社の振込先） ＋ master.performance（実績のマスタ）
--     （新しく）          report.export（月次集計・CSV を出す。アプリの画面だけで使う。データの読み取りは「全員分を見る」の RLS のまま）
--
--   役職の無い人の既定は、分ける前と同じ結果（分けた項目は元の項目と同じロール）。
--   今ある役職は、同じことができるように付け替える（下の 2）。誰の権限も変わらない。
--
--   ポリシーと関数は、すべての migration を流した状態の定義（pg_policies・pg_get_functiondef）から
--   機械的に作り、判定の Capability だけを置き換えている（043 と同じやり方）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 一覧・既定・引き継ぎ（アプリの src/modules/auth/domain/roles.ts と一致させる）
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission',
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」と集計は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all', 'report.export')
      then role in ('viewer', 'admin', 'owner')
    when cap in ('expense.create', 'invoice.create', 'received_invoice.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    -- 会社設定と給与（明細・全員分・人ごとの設定・年末調整）はオーナーだけ（045）
    when cap in ('organization.manage', 'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end')
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- 役職のできることに含まれるか。操作に要る「見る」「作る」は操作から引き継ぐ
--   （見られない画面で承認する、が起きないように。DB の関数は代理入力・交通費・送信の前に「作る」を確かめるため）
create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'expense.proxy', 'settlement.execute']::text[])
      or (cap = 'expense.create' and caps && array['expense.approve', 'expense.proxy']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send', 'invoice.payment']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[])
      or (cap = 'email.view' and caps && array['invoice.send']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.create' and caps && array['performance.proxy', 'performance.submission']::text[])
      -- 明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
      or (cap = 'payslip.view_all' and caps && array['payslip.manage', 'payroll.year_end']::text[])
      or (cap = 'payroll.profile' and caps && array['payslip.manage', 'payroll.year_end']::text[]);
$$;

-- -----------------------------------------------------------------------------
-- 2. 今ある役職を付け替える（同じことができるように。給与明細を持つ役職は給与の 4 つ、など）
--    分けた後の項目を 1 つも持たない役職だけを対象にする（2 回目は何もしない）
-- -----------------------------------------------------------------------------

-- 分ける前の項目を、同じことができる分けた後の項目へ置き換える（検証で確かめられるよう関数にしている）
create or replace function app.split_legacy_capabilities(caps text[])
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(distinct mapped order by mapped), '{}')
    from (
      select unnest(case c
               when 'performance.manage' then array['performance.proxy', 'performance.submission']
               when 'master.manage' then array['master.partners', 'master.expense', 'master.bank', 'master.performance']
               when 'payslip.manage' then array['payslip.manage', 'payslip.view_all', 'payroll.profile', 'payroll.year_end']
               when 'invoice.send' then array['invoice.send', 'invoice.payment', 'email.view']
               when 'expense.approve' then array['expense.approve', 'expense.proxy']
               else array[c]
             end) as mapped
        from unnest(caps) as c
      union
      -- 全員分を見られた役職は、月次集計・CSV も出せた
      select 'report.export'
       where caps && array[
               'expense.view_all', 'invoice.view_all', 'performance.view_all',
               'expense.approve', 'settlement.execute', 'invoice.send', 'performance.manage'
             ]::text[]
    ) as x
   where mapped = any (app.capabilities_for_roles());
$$;

revoke execute on function app.split_legacy_capabilities(text[]) from public;

do $$
declare
  role_row record;
  new_caps text[];
begin
  for role_row in
    select id, organization_id, capabilities
      from public.organization_roles
     where not (capabilities && array[
             'expense.proxy', 'invoice.payment', 'email.view', 'performance.proxy', 'performance.submission',
             'payslip.view_all', 'payroll.profile', 'payroll.year_end',
             'master.partners', 'master.expense', 'master.bank', 'master.performance', 'report.export'
           ]::text[])
  loop
    new_caps := app.split_legacy_capabilities(role_row.capabilities);
    if new_caps is distinct from (select coalesce(array_agg(distinct c order by c), '{}') from unnest(role_row.capabilities) as c) then
      update public.organization_roles set capabilities = new_caps where id = role_row.id;
      insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
      values (
        role_row.organization_id, null, 'role.capabilities_migrated', 'organization_role', role_row.id::text,
        jsonb_build_object('capabilities', role_row.capabilities),
        jsonb_build_object('capabilities', new_caps, 'reason', 'できることを 28 項目に分けた（047）')
      );
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. ストレージの追加ポリシー（源泉徴収票の PDF は年末調整の担当も置く。storage スキーマがある Supabase だけ）
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage スキーマがないため、ストレージの追加ポリシーの置き換えをスキップします（Supabase 以外の環境）';
    return;
  end if;
  begin
    execute $sql$drop policy if exists documents_insert on storage.objects$sql$;
    execute $sql$
      create policy documents_insert on storage.objects
        for insert to authenticated
        with check (
          bucket_id = 'documents'
          and (
               (select app.has_capability(((storage.foldername(name))[1])::uuid, 'expense.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'invoice.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'received_invoice.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'performance.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'payslip.manage'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'payroll.year_end'))
          )
        )
    $sql$;
    raise notice 'ok  ストレージの追加ポリシー（047）';
  exception when others then
    raise warning 'ストレージの追加ポリシーを置き換えられませんでした: %（管理画面の Storage から、上の条件で作り直してください）', sqlerrm;
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. ポリシーの置き換え（分けた Capability へ）
-- -----------------------------------------------------------------------------

-- bank_accounts INSERT
alter policy bank_accounts_insert on public.bank_accounts
  with check (( SELECT app.has_capability(bank_accounts.organization_id, 'master.bank'::text) AS has_capability));

-- bank_accounts UPDATE
alter policy bank_accounts_update on public.bank_accounts
  using (( SELECT app.has_capability(bank_accounts.organization_id, 'master.bank'::text) AS has_capability))
  with check (( SELECT app.is_member(bank_accounts.organization_id) AS is_member));

-- departments INSERT
alter policy departments_insert on public.departments
  with check (( SELECT app.has_capability(departments.organization_id, 'master.expense'::text) AS has_capability));

-- departments UPDATE
alter policy departments_update on public.departments
  using (( SELECT app.has_capability(departments.organization_id, 'master.expense'::text) AS has_capability))
  with check (( SELECT app.is_member(departments.organization_id) AS is_member));

-- email_events SELECT
alter policy email_events_select on public.email_events
  using (( SELECT app.has_capability(email_events.organization_id, 'email.view'::text) AS has_capability));

-- email_messages SELECT
alter policy email_messages_select on public.email_messages
  using (( SELECT app.has_capability(email_messages.organization_id, 'email.view'::text) AS has_capability));

-- expense_categories INSERT
alter policy expense_categories_insert on public.expense_categories
  with check (( SELECT app.has_capability(expense_categories.organization_id, 'master.expense'::text) AS has_capability));

-- expense_categories UPDATE
alter policy expense_categories_update on public.expense_categories
  using (( SELECT app.has_capability(expense_categories.organization_id, 'master.expense'::text) AS has_capability))
  with check (( SELECT app.is_member(expense_categories.organization_id) AS is_member));

-- files INSERT
alter policy files_insert on public.files
  with check (( SELECT (( SELECT app.has_capability(files.organization_id, 'expense.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'invoice.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'received_invoice.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'performance.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'payslip.manage'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'payroll.year_end'::text) AS has_capability))));

-- invoice_payments INSERT
alter policy invoice_payments_insert on public.invoice_payments
  with check (( SELECT app.has_capability(invoice_payments.organization_id, 'invoice.payment'::text) AS has_capability));

-- invoice_payments UPDATE
alter policy invoice_payments_update on public.invoice_payments
  using (( SELECT app.has_capability(invoice_payments.organization_id, 'invoice.payment'::text) AS has_capability))
  with check (( SELECT app.is_member(invoice_payments.organization_id) AS is_member));

-- member_payroll_profiles INSERT
alter policy member_payroll_profiles_insert on public.member_payroll_profiles
  with check ((( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = member_payroll_profiles.member_id) AND (m.organization_id = member_payroll_profiles.organization_id))))));

-- member_payroll_profiles SELECT
alter policy member_payroll_profiles_select on public.member_payroll_profiles
  using (( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability));

-- member_payroll_profiles UPDATE
alter policy member_payroll_profiles_update on public.member_payroll_profiles
  using (( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability))
  with check ((( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = member_payroll_profiles.member_id) AND (m.organization_id = member_payroll_profiles.organization_id))))));

-- partners INSERT
alter policy partners_insert on public.partners
  with check (( SELECT app.has_capability(partners.organization_id, 'master.partners'::text) AS has_capability));

-- partners UPDATE
alter policy partners_update on public.partners
  using (( SELECT app.has_capability(partners.organization_id, 'master.partners'::text) AS has_capability))
  with check (( SELECT app.is_member(partners.organization_id) AS is_member));

-- payment_terms INSERT
alter policy payment_terms_insert on public.payment_terms
  with check (( SELECT app.has_capability(payment_terms.organization_id, 'master.partners'::text) AS has_capability));

-- payment_terms UPDATE
alter policy payment_terms_update on public.payment_terms
  using (( SELECT app.has_capability(payment_terms.organization_id, 'master.partners'::text) AS has_capability))
  with check (( SELECT app.is_member(payment_terms.organization_id) AS is_member));

-- payslip_items SELECT
alter policy payslip_items_select on public.payslip_items
  using ((EXISTS ( SELECT 1
   FROM payslips p
  WHERE ((p.id = payslip_items.payslip_id) AND (( SELECT app.has_capability(p.organization_id, 'payslip.view_all'::text) AS has_capability) OR ((p.member_id = ( SELECT app.current_member_id(p.organization_id) AS current_member_id)) AND (p.sent_at IS NOT NULL)))))));

-- payslips SELECT
alter policy payslips_select on public.payslips
  using ((( SELECT app.has_capability(payslips.organization_id, 'payslip.view_all'::text) AS has_capability) OR ((member_id = ( SELECT app.current_member_id(payslips.organization_id) AS current_member_id)) AND (sent_at IS NOT NULL))));

-- performance_businesses INSERT
alter policy performance_businesses_insert on public.performance_businesses
  with check (( SELECT app.has_capability(performance_businesses.organization_id, 'master.performance'::text) AS has_capability));

-- performance_businesses UPDATE
alter policy performance_businesses_update on public.performance_businesses
  using (( SELECT app.has_capability(performance_businesses.organization_id, 'master.performance'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_businesses.organization_id) AS is_member));

-- performance_carriers INSERT
alter policy performance_carriers_insert on public.performance_carriers
  with check (( SELECT app.has_capability(performance_carriers.organization_id, 'master.performance'::text) AS has_capability));

-- performance_carriers UPDATE
alter policy performance_carriers_update on public.performance_carriers
  using (( SELECT app.has_capability(performance_carriers.organization_id, 'master.performance'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_carriers.organization_id) AS is_member));

-- performance_days UPDATE
alter policy performance_days_update on public.performance_days
  using ((( SELECT app.has_capability(performance_days.organization_id, 'performance.proxy'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(performance_days.organization_id) AS current_member_id))))
  with check (( SELECT app.is_member(performance_days.organization_id) AS is_member));

-- performance_site_weeks INSERT
alter policy performance_site_weeks_insert on public.performance_site_weeks
  with check ((( SELECT app.has_capability(performance_site_weeks.organization_id, 'master.performance'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM performance_sites s
  WHERE ((s.id = performance_site_weeks.site_id) AND (s.organization_id = performance_site_weeks.organization_id))))));

-- performance_site_weeks UPDATE
alter policy performance_site_weeks_update on public.performance_site_weeks
  using (( SELECT app.has_capability(performance_site_weeks.organization_id, 'master.performance'::text) AS has_capability))
  with check ((( SELECT app.is_member(performance_site_weeks.organization_id) AS is_member) AND (EXISTS ( SELECT 1
   FROM performance_sites s
  WHERE ((s.id = performance_site_weeks.site_id) AND (s.organization_id = performance_site_weeks.organization_id))))));

-- performance_sites INSERT
alter policy performance_sites_insert on public.performance_sites
  with check (( SELECT app.has_capability(performance_sites.organization_id, 'master.performance'::text) AS has_capability));

-- performance_sites UPDATE
alter policy performance_sites_update on public.performance_sites
  using (( SELECT app.has_capability(performance_sites.organization_id, 'master.performance'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_sites.organization_id) AS is_member));

-- performance_submission_exceptions INSERT
alter policy performance_submission_exceptions_insert on public.performance_submission_exceptions
  with check ((( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.submission'::text) AS has_capability) OR (( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.create'::text) AS has_capability) AND (member_id = ( SELECT app.current_member_id(performance_submission_exceptions.organization_id) AS current_member_id)))));

-- performance_submission_exceptions UPDATE
alter policy performance_submission_exceptions_update on public.performance_submission_exceptions
  using ((( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.submission'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(performance_submission_exceptions.organization_id) AS current_member_id))))
  with check (( SELECT app.is_member(performance_submission_exceptions.organization_id) AS is_member));

-- performance_submission_settings INSERT
alter policy performance_submission_settings_insert on public.performance_submission_settings
  with check (( SELECT app.has_capability(performance_submission_settings.organization_id, 'performance.submission'::text) AS has_capability));

-- performance_submission_settings UPDATE
alter policy performance_submission_settings_update on public.performance_submission_settings
  using (( SELECT app.has_capability(performance_submission_settings.organization_id, 'performance.submission'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_submission_settings.organization_id) AS is_member));

-- withholding_slip_deliveries INSERT
alter policy withholding_slip_deliveries_insert on public.withholding_slip_deliveries
  with check ((( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = withholding_slip_deliveries.member_id) AND (m.organization_id = withholding_slip_deliveries.organization_id))))));

-- withholding_slip_deliveries SELECT
alter policy withholding_slip_deliveries_select on public.withholding_slip_deliveries
  using ((( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(withholding_slip_deliveries.organization_id) AS current_member_id))));

-- withholding_slip_deliveries UPDATE
alter policy withholding_slip_deliveries_update on public.withholding_slip_deliveries
  using (( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability))
  with check (( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability));

-- year_end_adjustments INSERT
alter policy year_end_adjustments_insert on public.year_end_adjustments
  with check ((( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = year_end_adjustments.member_id) AND (m.organization_id = year_end_adjustments.organization_id))))));

-- year_end_adjustments SELECT
alter policy year_end_adjustments_select on public.year_end_adjustments
  using (( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability));

-- year_end_adjustments UPDATE
alter policy year_end_adjustments_update on public.year_end_adjustments
  using (( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability))
  with check ((( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = year_end_adjustments.member_id) AND (m.organization_id = year_end_adjustments.organization_id))))));

-- year_end_submissions SELECT
alter policy year_end_submissions_select on public.year_end_submissions
  using ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))));

-- year_end_submissions UPDATE
alter policy year_end_submissions_update on public.year_end_submissions
  using ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))))
  with check ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))));

-- -----------------------------------------------------------------------------
-- 5. 関数の置き換え（本文はすべての migration を流した状態の定義そのまま。判定の Capability だけを置き換えている）
-- -----------------------------------------------------------------------------

-- delete_bank_account
CREATE OR REPLACE FUNCTION app.delete_bank_account(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(acc.organization_id, 'master.bank') then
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
$function$;

-- delete_performance_day
CREATE OR REPLACE FUNCTION app.delete_performance_day(target_day_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

  is_admin := app.has_capability(day.organization_id, 'performance.proxy');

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
$function$;

-- delete_performance_master
CREATE OR REPLACE FUNCTION app.delete_performance_master(target_kind text, target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  org        uuid;
  removed    integer := 0;
  sites_gone integer := 0;
  remaining  integer;
begin
  if target_kind = 'site' then
    select organization_id into org from public.performance_sites
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'carrier' then
    select organization_id into org from public.performance_carriers
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'business' then
    select organization_id into org from public.performance_businesses
     where id = target_id and deleted_at is null
     for update;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;

  if org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not app.has_capability(org, 'master.performance') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  if target_kind = 'site' then
    delete from public.performance_entries
     where organization_id = org and site_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
    sites_gone := 1;
  elsif target_kind = 'carrier' then
    delete from public.performance_entries
     where organization_id = org and carrier_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where carrier_id = target_id and organization_id = org and deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  else
    -- 最後の 1 つは消さない（実績の画面が使えなくなるため）
    select count(*) into remaining from public.performance_businesses
     where organization_id = org and deleted_at is null and id <> target_id;
    if remaining = 0 then
      return jsonb_build_object('ok', false, 'reason', 'last_business');
    end if;

    delete from public.performance_entries e
     using public.performance_carriers c
     where e.organization_id = org and e.carrier_id = c.id and c.business_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites s
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
      from public.performance_carriers c
     where s.organization_id = org and s.carrier_id = c.id and c.business_id = target_id
       and s.deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where organization_id = org and business_id = target_id and deleted_at is null;

    update public.performance_businesses
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  end if;

  return jsonb_build_object('ok', true, 'deleted_entries', removed, 'deleted_sites', sites_gone);
end;
$function$;

-- record_invoice_payment
CREATE OR REPLACE FUNCTION app.record_invoice_payment(target_invoice uuid, target_paid_on date, target_amount bigint, target_method text DEFAULT NULL::text, target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  inv         public.invoices%rowtype;
  actor_id    uuid;
  actor_role  app.member_role;
  paid_total  bigint;
  remaining   bigint;
  payment_id  uuid;
begin
  select * into inv from public.invoices where id = target_invoice;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(inv.organization_id, 'invoice.payment') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_sent',
                              'current_status', inv.status::text);
  end if;

  if target_paid_on is null then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_required');
  end if;
  if target_paid_on > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_in_future');
  end if;

  if target_amount is null or target_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  end if;

  select coalesce(sum(amount), 0)::bigint into paid_total
    from public.invoice_payments
   where invoice_id = inv.id and voided_at is null;

  remaining := inv.total - paid_total;
  if target_amount > remaining then
    return jsonb_build_object('ok', false, 'reason', 'amount_exceeds_outstanding',
                              'remaining', remaining);
  end if;

  insert into public.invoice_payments
    (organization_id, invoice_id, paid_on, amount, method, note, created_by, updated_by)
  values
    (inv.organization_id, inv.id, target_paid_on, target_amount,
     nullif(btrim(coalesce(target_method, '')), ''),
     nullif(btrim(coalesce(target_note, '')), ''),
     auth.uid(), auth.uid())
  returning id into payment_id;

  return jsonb_build_object(
    'ok', true,
    'payment_id', payment_id,
    'remaining', remaining - target_amount
  );
end;
$function$;

-- save_performance_day
CREATE OR REPLACE FUNCTION app.save_performance_day(target_day_id uuid, target_member_id uuid, target_work_date date, target_worked boolean, target_note text, target_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  n_extra1 integer; n_extra2 integer; n_extra3 integer; n_extra4 integer;
  created    boolean;
  use_client boolean;
  v_client_id uuid;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  -- 会社設定: 実績にクライアント（発注元）を記録するか（既定は記録しない）
  use_client := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                           where organization_id = org and key = 'performance_client_enabled'), false);

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  is_admin := app.has_capability(org, 'performance.proxy');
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

    -- クライアントは会社設定で使う会社だけ必須（028）。使わない会社では受け取っても保存しない
    if use_client then
      if nullif(entry ->> 'client_id', '') is null then
        return jsonb_build_object('ok', false, 'reason', 'client_required', 'index', idx);
      end if;
      select * into v_client from public.partners
       where id = (entry ->> 'client_id')::uuid
         and organization_id = org
         and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
      end if;
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
      n_extra1 := coalesce((entry ->> 'extra1')::integer, 0);
      n_extra2 := coalesce((entry ->> 'extra2')::integer, 0);
      n_extra3 := coalesce((entry ->> 'extra3')::integer, 0);
      n_extra4 := coalesce((entry ->> 'extra4')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999
    or n_extra1 not between 0 and 999 or n_extra2 not between 0 and 999 or n_extra3 not between 0 and 999 or n_extra4 not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0)
    or (not v_carrier.uses_extra1 and n_extra1 > 0)
    or (not v_carrier.uses_extra2 and n_extra2 > 0)
    or (not v_carrier.uses_extra3 and n_extra3 > 0)
    or (not v_carrier.uses_extra4 and n_extra4 > 0) then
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
      extra1_count, extra2_count, extra3_count, extra4_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      case when use_client then nullif(entry ->> 'client_id', '')::uuid end,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      coalesce((entry ->> 'extra1')::integer, 0),
      coalesce((entry ->> 'extra2')::integer, 0),
      coalesce((entry ->> 'extra3')::integer, 0),
      coalesce((entry ->> 'extra4')::integer, 0),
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
$function$;

-- save_transport_expenses
CREATE OR REPLACE FUNCTION app.save_transport_expenses(target_member_id uuid, target_rows jsonb, target_submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m            public.organization_members%rowtype;
  org          uuid;
  actor_id     uuid;
  actor_role   app.member_role;
  is_admin     boolean;
  category     public.expense_categories%rowtype;
  category_code text;
  row_         jsonb;
  used_on_     date;
  amount_      bigint;
  site_id_     uuid;
  site         public.performance_sites%rowtype;
  destination_ text;
  route_       text;
  round_trip_  boolean;
  note_        text;
  has_note     boolean;
  existing     public.expenses%rowtype;
  new_status   app.expense_status;
  saved        integer := 0;
  cleared      integer := 0;
  skipped      integer := 0;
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
  if not app.has_capability(org, 'expense.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.has_capability(org, 'expense.proxy');

  -- 他人の立替を入れられるのは管理者だけ
  if actor_id <> target_member_id and not is_admin then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- 交通費に使う勘定科目は会社設定で決める（会社ごとに科目の作りが違うため）
  select coalesce(value #>> '{}', 'travel') into category_code
    from public.organization_settings
   where organization_id = org and key = 'transport_category_code';
  category_code := coalesce(category_code, 'travel');

  select * into category from public.expense_categories
   where organization_id = org and code = category_code and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'transport_category_missing',
                              'code', category_code);
  end if;

  new_status := case when target_submit then 'submitted' else 'draft' end;

  -- 備考の長さは、1 行も書く前にまとめて確かめる（途中の行まで保存されて止まることが無いように。044）
  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    note_ := nullif(btrim(coalesce(row_ ->> 'note', '')), '');
    if note_ is not null and char_length(note_) > 200 then
      return jsonb_build_object('ok', false, 'reason', 'note_too_long', 'used_on', row_ ->> 'used_on');
    end if;
  end loop;

  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    used_on_ := (row_ ->> 'used_on')::date;
    if used_on_ is null then
      return jsonb_build_object('ok', false, 'reason', 'date_required');
    end if;

    amount_      := coalesce((row_ ->> 'amount')::bigint, 0);
    site_id_     := nullif(row_ ->> 'site_id', '')::uuid;
    route_       := nullif(btrim(coalesce(row_ ->> 'route', '')), '');
    destination_ := nullif(btrim(coalesce(row_ ->> 'destination', '')), '');
    round_trip_  := coalesce((row_ ->> 'round_trip')::boolean, false);
    -- 備考（いつもと違う日の事情。044）。キーが無いとき（実績の登録から保存するとき）は、入っている備考を変えない
    has_note     := row_ ? 'note';
    note_        := nullif(btrim(coalesce(row_ ->> 'note', '')), '');

    -- 現場を選んだときは、その時点の名前を焼き付ける。
    -- マスタを改名しても、過去の交通費の根拠は変わらないようにするため。
    if site_id_ is not null then
      select * into site from public.performance_sites
       where id = site_id_ and organization_id = org and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'site_not_found');
      end if;
      destination_ := coalesce(destination_, site.name);
    end if;

    select * into existing from public.expenses
     where organization_id = org
       and payer_member_id = target_member_id
       and used_on = used_on_
       and is_transport
       and deleted_at is null
     order by created_at
     limit 1
     for update;

    if found then
      -- 申請より先に進んだ行には触れない
      if existing.status not in ('draft', 'returned') then
        skipped := skipped + 1;
        continue;
      end if;

      if amount_ <= 0 then
        update public.expenses
           set deleted_at = now(), updated_by = auth.uid()
         where id = existing.id;
        cleared := cleared + 1;
        continue;
      end if;

      update public.expenses
         set amount                = amount_,
             category_id           = category.id,
             transport_site_id     = site_id_,
             transport_destination = destination_,
             transport_route       = route_,
             transport_round_trip  = round_trip_,
             note                  = case when has_note then note_ else existing.note end,
             description           = coalesce(destination_, route_, '交通費'),
             status                = new_status,
             submitted_at          = case when target_submit then now() else existing.submitted_at end,
             updated_by            = auth.uid()
       where id = existing.id;
      saved := saved + 1;
      continue;
    end if;

    -- 金額が無い日は、そもそも作らない
    if amount_ <= 0 then
      continue;
    end if;

    insert into public.expenses (
      organization_id, payer_member_id, used_on, category_id, amount,
      tax_rate_type, payment_method, description,
      has_receipt, is_transport,
      transport_site_id, transport_destination, transport_route, transport_round_trip, note,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_, note_,
      new_status, case when target_submit then now() else null end,
      auth.uid(), auth.uid()
    );
    saved := saved + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'saved', saved,
    'cleared', cleared,
    'skipped', skipped,
    'submitted', target_submit
  );
end;
$function$;

-- set_default_bank_account
CREATE OR REPLACE FUNCTION app.set_default_bank_account(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if actor_id is null or not app.has_capability(acc.organization_id, 'master.bank') then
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
$function$;

-- set_submission_exception
CREATE OR REPLACE FUNCTION app.set_submission_exception(target_member_id uuid, target_work_date date, target_is_required boolean, target_note text, target_clear boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 他人の予定を触れるのは管理者だけ
  if actor_id <> target_member_id
     and not app.has_capability(org, 'performance.submission') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;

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
$function$;

-- set_submission_schedule
CREATE OR REPLACE FUNCTION app.set_submission_schedule(target_member_id uuid, target_year integer, target_month integer, target_dates date[], target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m             public.organization_members%rowtype;
  org           uuid;
  actor_id      uuid;
  actor_role    app.member_role;
  month_start   date;
  month_end     date;
  setting       public.performance_submission_settings%rowtype;
  weekday_names text[] := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  chosen        date[];
  day_          date;
  wants         boolean;
  weekday_due   boolean;
  clean_note    text;
  required_days integer := 0;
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
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if actor_id <> target_member_id
     and not app.has_capability(org, 'performance.submission') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  month_start := make_date(target_year, target_month, 1);
  month_end   := (month_start + interval '1 month' - interval '1 day')::date;

  -- その月の日付だけを残し、重複を除く
  select coalesce(array_agg(distinct d), '{}'::date[]) into chosen
    from unnest(coalesce(target_dates, '{}'::date[])) as d
   where d between month_start and month_end;

  select * into setting from public.performance_submission_settings
   where organization_id = org and member_id = target_member_id;

  clean_note := nullif(btrim(coalesce(target_note, '')), '');

  for day_ in select generate_series(month_start, month_end, interval '1 day')::date loop
    wants := day_ = any (chosen);

    -- 曜日の設定でもともと対象になる日か
    weekday_due := setting.id is not null
                   and setting.is_required
                   and not coalesce(setting.uses_schedule, false)
                   and weekday_names[extract(isodow from day_)::integer] = any (setting.weekdays);

    if wants then
      required_days := required_days + 1;

      update public.performance_submission_exceptions
         set is_required = true,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, true, clean_note, auth.uid(), auth.uid());
      end if;

    elsif weekday_due then
      -- 曜日では対象になる日だが、予定から外れた。明示的に「対象外」を残す
      update public.performance_submission_exceptions
         set is_required = false,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, false, clean_note, auth.uid(), auth.uid());
      end if;

    else
      -- もともと対象でない日。行を残す意味がないので取り消す
      update public.performance_submission_exceptions
         set deleted_at = now(), updated_by = auth.uid()
       where organization_id = org and member_id = target_member_id
         and work_date = day_ and deleted_at is null;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', target_year,
    'month', target_month,
    'required_days', required_days
  );
end;
$function$;

-- set_submission_setting
CREATE OR REPLACE FUNCTION app.set_submission_setting(target_member_id uuid, target_is_required boolean, target_weekdays text[], target_note text, target_uses_schedule boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(org, 'performance.submission') then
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

  -- 出勤予定で決める人は曜日を見ないが、表の制約（曜日が 1 つ以上）があるため
  -- 既定の毎日を入れておく。画面でも「曜日は使わない」と出す。
  if target_uses_schedule and array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  -- 対象にするなら曜日が 1 つ以上必要。外すなら is_required を false にする。
  if target_is_required and array_length(clean_days, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'weekdays_required');
  end if;
  if array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  insert into public.performance_submission_settings
    (organization_id, member_id, is_required, weekdays, uses_schedule, note, created_by, updated_by)
  values
    (org, target_member_id, coalesce(target_is_required, true), clean_days,
     coalesce(target_uses_schedule, false),
     nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
  on conflict (organization_id, member_id) do update
    set is_required   = excluded.is_required,
        weekdays      = excluded.weekdays,
        uses_schedule = excluded.uses_schedule,
        note          = excluded.note,
        updated_by    = auth.uid()
  returning id into setting_id;

  return jsonb_build_object('ok', true, 'setting_id', setting_id);
end;
$function$;

-- void_invoice_payment
CREATE OR REPLACE FUNCTION app.void_invoice_payment(target_payment uuid, target_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  pay        public.invoice_payments%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  reason     text;
begin
  select * into pay from public.invoice_payments where id = target_payment;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(pay.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(pay.organization_id, 'invoice.payment') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if pay.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'payment_already_voided');
  end if;

  reason := nullif(btrim(coalesce(target_reason, '')), '');
  if reason is null then
    return jsonb_build_object('ok', false, 'reason', 'void_reason_required');
  end if;

  update public.invoice_payments
     set voided_at   = now(),
         voided_by   = actor_id,
         void_reason = reason,
         updated_by  = auth.uid()
   where id = pay.id;

  return jsonb_build_object('ok', true, 'payment_id', pay.id);
end;
$function$;

-- ═══════════════════════════════════════════════════════════════════════
-- 048_restrict_invoice_visibility.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 048. 請求書・受け取った請求書・取引先を、権限のある人だけに見せる（2026-11-12。ADR 0033）
--
-- 【利用者の指示 2026-11-12】
--   「給与明細・請求書は、オーナー以外には見えないようにしたい」
--   「請求書・取引先・受け取った請求書の一覧が、役職に関係なくメンバー全員に見えてしまいます。
--    この一覧を、オーナー（または権限を付けた役職）以外には見えないようにしてほしいです」
--
-- 1. 役職の無いメンバーの既定から「請求書を作る」「受け取った請求書を登録する」を外す
--    （標準のメンバーは経費の申請と実績の登録だけ。請求書を任せる人には役職で付ける）
-- 2. 見える範囲（RLS）
--      請求書（明細・入金も）   … 全員分を見る人。作る人は自分が作った分だけ
--      受け取った請求書         … 確認・支払済にする人。登録する人は自分が登録した分だけ
--      取引先・支払条件         … 取引先を直す・請求書・受け取った請求書・経費の全員分に関わる人
--      実績のクライアント名     … 実績を登録する人は関数 app.list_performance_clients で名前だけ（取引先の詳細は見せない）
--      AI の読み取り記録        … 会社設定を扱う人だけ（アプリは秘密キーでしか読まない）
-- 3. 添付ファイル（files と Storage）は、紐づく行（領収書・請求書・受け取った請求書・給与明細・
--    源泉徴収票）が見える人と、置いた本人だけに見せる。
--    これまでは会社のメンバーなら誰でも files の行（場所）を読めた。給与明細の PDF もその 1 つ。
--    領収書（receipts）も、経費が見える人だけにする（経費は本人と全員分を見る人）。
-- 4. 請求書の修正（app.save_invoice）: 全員分を見られない人は、自分が作った請求書だけ
--
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 既定: メンバーは経費の申請と実績の登録だけ
-- -----------------------------------------------------------------------------

create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」と集計は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all', 'report.export')
      then role in ('viewer', 'admin', 'owner')
    -- 標準のメンバーが作れるのは、経費と実績だけ（048。請求書は役職で付ける）
    when cap in ('expense.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    -- 会社設定と給与（明細・全員分・人ごとの設定・年末調整）はオーナーだけ（045）
    when cap in ('organization.manage', 'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end')
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- 取引先・支払条件を見てよいか（取引先を選ぶ・名前を出す画面を使う人）
create or replace function app.can_see_partners(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.has_capability(org, 'master.partners')
      or app.has_capability(org, 'invoice.create')
      or app.has_capability(org, 'invoice.view_all')
      or app.has_capability(org, 'received_invoice.create')
      or app.has_capability(org, 'received_invoice.manage')
      or app.has_capability(org, 'expense.view_all');
$$;

revoke execute on function app.can_see_partners(uuid) from public;
grant execute on function app.can_see_partners(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 見える範囲
-- -----------------------------------------------------------------------------

-- 請求書: 全員分を見る人。作る人は自分が作った分だけ
drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated
  using (
    (select app.has_capability(organization_id, 'invoice.view_all'))
    or ((select app.has_capability(organization_id, 'invoice.create')) and created_by = (select auth.uid()))
  );

-- 明細・入金は、請求書が見える人だけ（請求書の RLS がそのまま効く）
drop policy if exists invoice_items_select on public.invoice_items;
create policy invoice_items_select on public.invoice_items
  for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_items.invoice_id));

drop policy if exists invoice_payments_select on public.invoice_payments;
create policy invoice_payments_select on public.invoice_payments
  for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_payments.invoice_id));

-- そのファイルを置いたのが呼び出した本人か（領収書・受け取った請求書に付けるときの確認）。
-- files の RLS は領収書・受け取った請求書を見に行くため、付ける側のポリシーから files を直接読むと
-- ポリシーが循環する。ここは秘密の権限で files を読み、置いた人だけを比べる
create or replace function app.file_uploaded_by_me(target_file_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.files f
     where f.id = target_file_id
       and f.uploaded_by = auth.uid()
       and app.is_member(f.organization_id)
  );
$$;

revoke execute on function app.file_uploaded_by_me(uuid) from public;
grant execute on function app.file_uploaded_by_me(uuid) to authenticated;

-- 受け取った請求書: 登録した人を残す（これまでの行は空。メールで届いたものも空）
alter table public.received_invoices
  add column if not exists created_by uuid references public.users (id) default auth.uid();

drop policy if exists received_invoices_select on public.received_invoices;
create policy received_invoices_select on public.received_invoices
  for select to authenticated
  using (
    (select app.has_capability(organization_id, 'received_invoice.manage'))
    or ((select app.has_capability(organization_id, 'received_invoice.create')) and created_by = (select auth.uid()))
  );

-- 登録は本人の名前で、本人が置いたファイルだけを付けられる
drop policy if exists received_invoices_insert on public.received_invoices;
create policy received_invoices_insert on public.received_invoices
  for insert to authenticated
  with check (
    (select app.has_capability(organization_id, 'received_invoice.create'))
    and status = 'unconfirmed'
    and source = 'upload'
    and created_by = (select auth.uid())
    and (file_id is null or app.file_uploaded_by_me(file_id))
  );

-- 取引先・支払条件
drop policy if exists partners_select on public.partners;
create policy partners_select on public.partners
  for select to authenticated
  using ((select app.can_see_partners(organization_id)));

drop policy if exists payment_terms_select on public.payment_terms;
create policy payment_terms_select on public.payment_terms
  for select to authenticated
  using ((select app.can_see_partners(organization_id)));

-- AI の読み取り記録（アプリは秘密キーで読み書きする。画面・API からは会社設定を扱う人だけ）
drop policy if exists ai_reviews_select on public.ai_reviews;
create policy ai_reviews_select on public.ai_reviews
  for select to authenticated
  using ((select app.has_capability(organization_id, 'organization.manage')));

-- 実績のクライアント（取引先の名前だけ）。実績を登録する人・全員分を見る人に
create or replace function app.list_performance_clients(target_organization_id uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id, p.name
    from public.partners p
   where p.organization_id = target_organization_id
     and p.deleted_at is null
     and (app.has_capability(target_organization_id, 'performance.create')
          or app.has_capability(target_organization_id, 'performance.view_all')
          or app.can_see_partners(target_organization_id))
   order by p.last_used_at desc nulls last, p.name;
$$;

revoke execute on function app.list_performance_clients(uuid) from public;
grant execute on function app.list_performance_clients(uuid) to authenticated;

create or replace function public.list_performance_clients(target_organization_id uuid)
returns table (id uuid, name text)
language sql
stable
set search_path = public, pg_temp
as $$
  select * from app.list_performance_clients(target_organization_id);
$$;

revoke execute on function public.list_performance_clients(uuid) from public;
grant execute on function public.list_performance_clients(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 添付ファイル
-- -----------------------------------------------------------------------------

-- 領収書: 経費が見える人（本人・全員分を見る人）と、置いた本人
drop policy if exists receipts_select on public.receipts;
create policy receipts_select on public.receipts
  for select to authenticated
  using (
    created_by = (select auth.uid())
    or exists (select 1 from public.expenses e where e.id = receipts.expense_id)
  );

-- 領収書に付けられるのは、自分で置いたファイルだけ（他人のファイルの番号を付けて読む、をさせない）
drop policy if exists receipts_insert on public.receipts;
create policy receipts_insert on public.receipts
  for insert to authenticated
  with check (
    (select app.has_capability(organization_id, 'expense.create'))
    and app.file_uploaded_by_me(file_id)
    and (thumbnail_file_id is null or app.file_uploaded_by_me(thumbnail_file_id))
  );

-- files: 置いた本人と、紐づく行が見える人だけ（それぞれの表の RLS がそのまま効く）
drop policy if exists files_select on public.files;
create policy files_select on public.files
  for select to authenticated
  using (
    (select app.is_member(organization_id))
    and (
      uploaded_by = (select auth.uid())
      or exists (select 1 from public.receipts r where r.file_id = files.id or r.thumbnail_file_id = files.id)
      or exists (select 1 from public.invoices i where i.pdf_file_id = files.id)
      or exists (select 1 from public.received_invoices ri where ri.file_id = files.id)
      or exists (select 1 from public.payslips ps where ps.pdf_file_id = files.id)
      or exists (select 1 from public.withholding_slip_deliveries w where w.file_id = files.id)
    )
  );

create index if not exists files_path_idx on public.files (bucket, path) where path is not null;
create index if not exists receipts_file_idx on public.receipts (file_id);
create index if not exists receipts_thumbnail_file_idx on public.receipts (thumbnail_file_id) where thumbnail_file_id is not null;
create index if not exists invoices_pdf_file_idx on public.invoices (pdf_file_id) where pdf_file_id is not null;
create index if not exists received_invoices_file_idx on public.received_invoices (file_id) where file_id is not null;
create index if not exists payslips_pdf_file_idx on public.payslips (pdf_file_id) where pdf_file_id is not null;
create index if not exists withholding_slip_deliveries_file_idx on public.withholding_slip_deliveries (file_id);

-- Storage の書類（documents）: files の行が見える人と、置いた本人だけ（storage スキーマがある Supabase だけ）
do $$
declare
  owner_expr text;
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage スキーマがないため、ストレージの閲覧ポリシーの置き換えをスキップします（Supabase 以外の環境）';
    return;
  end if;
  -- 置いた人の列は、新しい Storage では owner_id（text）、古いものでは owner（uuid）
  if exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'objects' and column_name = 'owner_id') then
    owner_expr := 'owner_id = (select auth.uid()::text)';
  else
    owner_expr := 'owner = (select auth.uid())';
  end if;
  begin
    execute $sql$drop policy if exists documents_select on storage.objects$sql$;
    execute format($sql$
      create policy documents_select on storage.objects
        for select to authenticated
        using (
          bucket_id = 'documents'
          and (select app.is_member(((storage.foldername(name))[1])::uuid))
          and (
            %s
            or exists (select 1 from public.files f where f.bucket = 'documents' and f.path = objects.name)
          )
        )
    $sql$, owner_expr);
    raise notice 'ok  ストレージの閲覧ポリシー（048）';
  exception when others then
    raise warning 'ストレージの閲覧ポリシーを置き換えられませんでした: %（管理画面の Storage から、上の条件で作り直してください）', sqlerrm;
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. 請求書の修正: 全員分を見られない人は、自分が作った請求書だけ
--    （本文はすべての migration を流した状態の定義そのまま。見える範囲の確認だけを足している）
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.save_invoice(target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date, target_subject text, target_note text, target_items jsonb, target_send_mode text DEFAULT 'now'::text, target_send_at timestamp with time zone DEFAULT NULL::timestamp with time zone, target_bank_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(p.organization_id, 'invoice.create') then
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

  -- ── 新規：番号はまだ付けない（承認するときに付ける。034） ──────────
  if target_invoice_id is null then
    if target_bank_account_id is null then
      select * into bank from public.bank_accounts
       where organization_id = p.organization_id and deleted_at is null
       order by is_default desc, sort_order, created_at
       limit 1;
    end if;
    bank_id   := bank.id;
    bank_json := app.bank_snapshot(bank);

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, bank_account_id, bank_snapshot,
      recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, null, null, extract(year from target_issue_date)::integer,
      p.id, snapshot, bank_id, bank_json,
      default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号（付いていれば）は据え置き、承認・予約・PDF は取り消す ─
  else
    select * into inv from public.invoices where id = target_invoice_id for update;
    if not found or inv.organization_id <> p.organization_id then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    -- 全員分を見られない人は、自分が作った請求書だけを直せる（048。見えない請求書は無いものとして扱う）
    if not app.has_capability(p.organization_id, 'invoice.view_all') and inv.created_by is distinct from auth.uid() then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    if inv.status not in ('pending_approval', 'approved', 'scheduled') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'current_status', inv.status);
    end if;
    -- 承認後の修正は承認者だけが行える（承認を取り消すことになるため）
    if inv.status <> 'pending_approval' and not app.has_capability(p.organization_id, 'invoice.send') then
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
           issue_year       = case when inv.invoice_number is null
                                   then extract(year from target_issue_date)::integer
                                   else inv.issue_year end,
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
$function$;

-- ═══════════════════════════════════════════════════════════════════════
-- 049_shift_import.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 049. シフト表の取り込み（2026-11-30。ADR 0035）
--
-- 【利用者の指示 2026-11-28〜30】
--   「シフト管理ですが、既存でスプシ等で管理している会社が多いです。
--    その内容を手動でいいので連携させ読み取りカレンダーに反映させたい」
--   「各会社によって項目名は違うと感じています」
--   確かめたこと: 現場は入れない（出勤か休みかだけ）／元本と Vertex の両方／役職で付ける／
--   表の読み方の指定は会社ごとに覚える／空欄の日は休み／
--   「提出設定・全員の出勤予定を決める」の人には自動で付ける
--
-- 【仕組み】
--   スプレッドシートからコピーした表を、画面（ブラウザ）で読み取って「誰の何日が出勤か」に直す。
--   表の形・記号・名前の当て方は会社ごとに違うので、画面で選んでもらい、その指定を会社ごとに覚える
--   （organization_settings の performance_shift_import_preset）。
--   DB に届くのは「人ごとの出勤日」だけ。1 か月ぶんを、表に載っている人の分だけ丸ごと置き換える。
--   置き換えの決まりは出勤予定の画面（023 の set_submission_schedule）と同じ:
--   保存したあとの対象日 = 渡した日。曜日で決める人の、曜日では対象になる休みの日には「対象外」を残す。
--
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. できること「シフトを取り込む（全員の出勤予定を入れる）」
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission',
    'performance.shift',
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

-- 「提出設定・全員の出勤予定を決める」の人は、今でも全員の出勤予定を 1 人ずつ入れられる。
-- 同じことをまとめてするだけなので、シフトの取り込みも一緒に付ける（利用者の回答 2026-11-30）
create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'expense.proxy', 'settlement.execute']::text[])
      or (cap = 'expense.create' and caps && array['expense.approve', 'expense.proxy']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send', 'invoice.payment']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[])
      or (cap = 'email.view' and caps && array['invoice.send']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.create' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.shift' and caps && array['performance.submission']::text[])
      -- 明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
      or (cap = 'payslip.view_all' and caps && array['payslip.manage', 'payroll.year_end']::text[])
      or (cap = 'payroll.profile' and caps && array['payslip.manage', 'payroll.year_end']::text[]);
$$;

-- -----------------------------------------------------------------------------
-- 2. 取り込み（1 か月ぶん・表に載っている人の分を置き換える）
--
--   entries: [{ "member_id": "<uuid>", "dates": ["2026-12-01", ...] }, ...]
--   すべて確かめてから書く。1 人でも不正なら何も書かない（関数全体が 1 つのトランザクション）。
-- -----------------------------------------------------------------------------

create or replace function app.import_shift_schedules(
  target_organization_id uuid,
  target_year            integer,
  target_month           integer,
  entries                jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org           uuid := target_organization_id;
  actor_id      uuid;
  actor_role    app.member_role;
  month_start   date;
  month_end     date;
  weekday_names text[] := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  entry         jsonb;
  member_id_    uuid;
  seen          uuid[] := '{}'::uuid[];
  raw_date      jsonb;
  chosen        date[];
  setting       public.performance_submission_settings%rowtype;
  day_          date;
  wants         boolean;
  weekday_due   boolean;
  member_days   integer;
  total_days    integer := 0;
  member_count  integer := 0;
begin
  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.shift') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;
  month_start := make_date(target_year, target_month, 1);
  month_end   := (month_start + interval '1 month' - interval '1 day')::date;

  if entries is null or jsonb_typeof(entries) <> 'array' or jsonb_array_length(entries) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
  end if;
  if jsonb_array_length(entries) > 1000 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_entries');
  end if;

  -- 先にすべて確かめる（会社のメンバーか・利用中か・同じ人が 2 回ないか・日付がその月か）
  for entry in select value from jsonb_array_elements(entries) loop
    if jsonb_typeof(entry) <> 'object'
       or jsonb_typeof(entry -> 'member_id') <> 'string'
       or jsonb_typeof(entry -> 'dates') <> 'array' then
      return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
    end if;
    begin
      member_id_ := (entry ->> 'member_id')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
    end;
    if member_id_ = any (seen) then
      return jsonb_build_object('ok', false, 'reason', 'duplicate_member');
    end if;
    seen := seen || member_id_;
    if not exists (
      select 1 from public.organization_members m
       where m.id = member_id_ and m.organization_id = org and m.deleted_at is null and m.is_active
    ) then
      return jsonb_build_object('ok', false, 'reason', 'member_not_found');
    end if;
    for raw_date in select value from jsonb_array_elements(entry -> 'dates') loop
      if jsonb_typeof(raw_date) <> 'string' or (raw_date #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' then
        return jsonb_build_object('ok', false, 'reason', 'date_invalid');
      end if;
      begin
        day_ := (raw_date #>> '{}')::date;
      exception when others then
        return jsonb_build_object('ok', false, 'reason', 'date_invalid');
      end;
      if day_ < month_start or day_ > month_end then
        return jsonb_build_object('ok', false, 'reason', 'date_out_of_month');
      end if;
    end loop;
  end loop;

  -- 書く（出勤予定の画面と同じ決まり。023 の set_submission_schedule の書き方を写した）
  for entry in select value from jsonb_array_elements(entries) loop
    member_id_ := (entry ->> 'member_id')::uuid;
    select coalesce(array_agg(distinct (d #>> '{}')::date), '{}'::date[]) into chosen
      from jsonb_array_elements(entry -> 'dates') as d;

    setting := null;
    select * into setting from public.performance_submission_settings
     where organization_id = org and member_id = member_id_;

    member_days := 0;
    for day_ in select generate_series(month_start, month_end, interval '1 day')::date loop
      wants := day_ = any (chosen);
      weekday_due := setting.id is not null
                     and setting.is_required
                     and not coalesce(setting.uses_schedule, false)
                     and weekday_names[extract(isodow from day_)::integer] = any (setting.weekdays);

      if wants then
        member_days := member_days + 1;
        update public.performance_submission_exceptions
           set is_required = true, note = null, deleted_at = null, updated_by = auth.uid()
         where organization_id = org and member_id = member_id_ and work_date = day_;
        if not found then
          insert into public.performance_submission_exceptions
            (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
          values (org, member_id_, day_, true, null, auth.uid(), auth.uid());
        end if;
      elsif weekday_due then
        -- 曜日では対象になる日だが、シフトでは休み。明示的に「対象外」を残す
        update public.performance_submission_exceptions
           set is_required = false, note = null, deleted_at = null, updated_by = auth.uid()
         where organization_id = org and member_id = member_id_ and work_date = day_;
        if not found then
          insert into public.performance_submission_exceptions
            (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
          values (org, member_id_, day_, false, null, auth.uid(), auth.uid());
        end if;
      else
        update public.performance_submission_exceptions
           set deleted_at = now(), updated_by = auth.uid()
         where organization_id = org and member_id = member_id_
           and work_date = day_ and deleted_at is null;
      end if;
    end loop;

    total_days := total_days + member_days;
    member_count := member_count + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', target_year,
    'month', target_month,
    'members', member_count,
    'required_days', total_days
  );
end;
$$;

comment on function app.import_shift_schedules is
  'シフト表の取り込み（049）。1 か月ぶんを、渡した人の分だけ置き換える。「シフトを取り込む」の人。1 人でも不正なら何も書かない。';

create or replace function public.import_shift_schedules(
  target_organization_id uuid, target_year integer, target_month integer, entries jsonb
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.import_shift_schedules(target_organization_id, target_year, target_month, entries);
$$;

revoke execute on function app.import_shift_schedules(uuid, integer, integer, jsonb) from public, anon;
revoke execute on function public.import_shift_schedules(uuid, integer, integer, jsonb) from public, anon;
grant execute on function app.import_shift_schedules(uuid, integer, integer, jsonb) to authenticated;
grant execute on function public.import_shift_schedules(uuid, integer, integer, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 表の読み方の指定を会社ごとに覚える
--
--   会社設定は本来オーナーだけが書く。この 1 項目だけは、取り込む人が書けるようにする
--   （来月は誰が取り込んでも、同じ指定が最初から入っているように）。
--   中身は画面が組み立てる（人の並び・記号ごとの出勤／休み・表の名前とメンバーの対応）。
--   形は src/modules/organizations/settings.ts が確かめ、壊れていれば既定値（指定なし）に戻る。
-- -----------------------------------------------------------------------------

create or replace function app.save_shift_import_preset(target_organization_id uuid, preset jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org uuid := target_organization_id;
begin
  if not app.is_member(org) then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.shift') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if preset is null or jsonb_typeof(preset) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'preset_invalid');
  end if;
  if octet_length(preset::text) > 65536 then
    return jsonb_build_object('ok', false, 'reason', 'preset_too_large');
  end if;

  insert into public.organization_settings (organization_id, key, value, updated_by)
  values (org, 'performance_shift_import_preset', preset, auth.uid())
  on conflict (organization_id, key) do update
    set value = excluded.value, updated_by = excluded.updated_by;

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.save_shift_import_preset is
  'シフト表の読み方の指定を会社ごとに覚える（049）。「シフトを取り込む」の人が書ける唯一の会社設定。';

create or replace function public.save_shift_import_preset(target_organization_id uuid, preset jsonb)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_shift_import_preset(target_organization_id, preset);
$$;

revoke execute on function app.save_shift_import_preset(uuid, jsonb) from public, anon;
revoke execute on function public.save_shift_import_preset(uuid, jsonb) from public, anon;
grant execute on function app.save_shift_import_preset(uuid, jsonb) to authenticated;
grant execute on function public.save_shift_import_preset(uuid, jsonb) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 050_performance_leave_requests.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 050. 希望休の申請（Vertex の 049・ADR 0035 を 2026-12-04 に元本へ移した。ADR 0037）
--
-- 【元本に入れた理由（利用者の指示 2026-12-04）】
--   シフト表とスプレッドシートの連携（051）を元本と Vertex の両方に入れるため、その前提の希望休も元本に入れる。
--   内容は Vertex の 049 と同じ。できることの一覧（capabilities_all）は、元本の 049（シフトの取り込み）に
--   performance.leave を足したもの（30 項目）。
--
-- 以下は Vertex の 049 の説明（そのまま）。
--
-- 【利用者の指示 2026-11-16】
--   「Vertex 用に希望休の申請が日報欄からできるようにするのと、その申請をカレンダー欄の横に
--    対応済みと未対応でわけ、役職ごとで対応できるようにしたいです」「元本はいじらなくていいです」
--   確かめたこと: 対応 = 承認・却下（承認するとその日を本人の出勤予定から外す）／
--   日付を複数選んで 1 回で申請（理由は任意。対応は 1 日ずつ）／対応できるのは新しい項目を付けた役職／
--   締め切りを設ける（翌月分は前月の決めた日まで）
--
-- 会社ごとの切り替えは会社設定（どの会社にも決まった値を入れない）:
--   performance_leave_request_enabled       … 希望休を使うか（既定 false）
--   performance_leave_request_deadline_day  … 締め切り。「その月の希望休は前月の N 日まで」（既定なし = 締め切りなし）
--
-- 1 行 = 1 人の 1 日。まとめて出した申請は batch_id でつながる。
-- 承認すると performance_submission_exceptions に「この日は対象外（希望休）」を入れる
-- （曜日で決める人もシフト制の人も、同じ仕組みで提出対象から外れる。019・023）。
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. できること「希望休に対応する」（役職で付ける。既定は管理者以上 = 実質オーナー）
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission',
    'performance.shift', 'performance.leave',
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

-- -----------------------------------------------------------------------------
-- 2. 表
-- -----------------------------------------------------------------------------

create table if not exists public.performance_leave_requests (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  leave_date      date not null,
  -- まとめて出した申請のまとまり（同じ回に出した日は同じ値）
  batch_id        uuid not null,
  reason          text,

  status          text not null default 'pending'
                  check (status in ('pending', 'approved', 'rejected')),
  decided_by      uuid references public.users (id),
  decided_at      timestamptz,
  -- 却下の理由（却下では必須）。承認のひとことにも使える
  decision_note   text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  constraint performance_leave_requests_decided
    check ((status = 'pending') = (decided_at is null))
);

comment on table public.performance_leave_requests is
  '希望休の申請（1 行 = 1 人の 1 日。049・ADR 0035）。承認すると提出対象から外す例外を入れる。';

-- 同じ人の同じ日は、未対応か承認済みが 1 件だけ（却下された日は出し直せる）
create unique index if not exists performance_leave_requests_open_unique
  on public.performance_leave_requests (organization_id, member_id, leave_date)
  where status in ('pending', 'approved');

create index if not exists performance_leave_requests_status_idx
  on public.performance_leave_requests (organization_id, status, leave_date);

drop trigger if exists performance_leave_requests_updated_at on public.performance_leave_requests;
create trigger performance_leave_requests_updated_at
  before update on public.performance_leave_requests
  for each row execute function app.set_updated_at();

alter table public.performance_leave_requests enable row level security;
alter table public.performance_leave_requests force row level security;
revoke all on public.performance_leave_requests from anon, authenticated;
-- 書き込みは関数だけ（締め切り・重複・承認の反映を 1 か所で確かめるため）
grant select on public.performance_leave_requests to authenticated;

-- 見えるのは本人の分と、希望休に対応する人
drop policy if exists performance_leave_requests_select on public.performance_leave_requests;
create policy performance_leave_requests_select on public.performance_leave_requests
  for select to authenticated
  using (
    (select app.has_capability(organization_id, 'performance.leave'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- -----------------------------------------------------------------------------
-- 3. 申請する（本人）
-- -----------------------------------------------------------------------------

create or replace function app.submit_leave_request(
  target_organization_id uuid,
  target_dates date[],
  target_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org         uuid := target_organization_id;
  me          uuid;
  enabled     boolean;
  deadline    integer;
  today       date := (now() at time zone 'Asia/Tokyo')::date;
  d           date;
  month_start date;
  batch       uuid := gen_random_uuid();
  added       integer := 0;
  skipped     date[] := '{}';
  clean       date[];
  limit_date  date;
begin
  me := app.current_member_id(org);
  if me is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  enabled := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                        where organization_id = org and key = 'performance_leave_request_enabled'), false);
  if not enabled then
    return jsonb_build_object('ok', false, 'reason', 'leave_disabled');
  end if;
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  select array_agg(distinct x order by x) into clean from unnest(coalesce(target_dates, '{}')) as x where x is not null;
  if clean is null or array_length(clean, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_dates');
  end if;
  if array_length(clean, 1) > 62 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_dates');
  end if;

  deadline := (select (value #>> '{}')::integer from public.organization_settings
                where organization_id = org and key = 'performance_leave_request_deadline_day');

  foreach d in array clean loop
    -- 今日より前と、1 年より先は受け付けない
    if d < today or d > today + 366 then
      return jsonb_build_object('ok', false, 'reason', 'date_out_of_range', 'date', d);
    end if;
    -- 締め切り: その月の希望休は前月の N 日まで（N 日を過ぎたら出せない）
    if deadline is not null and deadline between 1 and 28 then
      month_start := date_trunc('month', d)::date;
      limit_date := (month_start - interval '1 month')::date + (deadline - 1);
      if today > limit_date then
        return jsonb_build_object('ok', false, 'reason', 'past_deadline', 'date', d, 'deadline', limit_date);
      end if;
    end if;
  end loop;

  foreach d in array clean loop
    -- すでに未対応・承認済みの日は飛ばす（二重に出さない）
    if exists (select 1 from public.performance_leave_requests
                where organization_id = org and member_id = me and leave_date = d
                  and status in ('pending', 'approved')) then
      skipped := skipped || d;
      continue;
    end if;
    insert into public.performance_leave_requests
      (organization_id, member_id, leave_date, batch_id, reason, created_by, updated_by)
    values
      (org, me, d, batch, nullif(btrim(coalesce(target_reason, '')), ''), auth.uid(), auth.uid());
    added := added + 1;
  end loop;

  return jsonb_build_object('ok', true, 'added', added, 'skipped', to_jsonb(skipped), 'batch_id', batch);
end;
$$;

comment on function app.submit_leave_request is
  '希望休を申請する（本人。049）。会社設定で有効な会社だけ。締め切り・重複を確かめる。';

-- -----------------------------------------------------------------------------
-- 4. 承認・却下する（希望休に対応する人）
-- -----------------------------------------------------------------------------

create or replace function app.decide_leave_request(
  target_request_id uuid,
  target_approve boolean,
  target_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req        public.performance_leave_requests%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  note       text := nullif(btrim(coalesce(target_note, '')), '');
  existing   uuid;
begin
  select * into req from public.performance_leave_requests where id = target_request_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'request_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(req.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'request_not_found');
  end if;
  if not app.has_capability(req.organization_id, 'performance.leave') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 自分の希望休は自分で決めない（オーナーは最終の判断者なので除く）
  if req.member_id = actor_id and actor_role <> 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'self_decision');
  end if;
  if req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'already_decided');
  end if;
  if not coalesce(target_approve, false) and note is null then
    return jsonb_build_object('ok', false, 'reason', 'note_required');
  end if;

  update public.performance_leave_requests
     set status = case when target_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_note = note,
         updated_by = auth.uid()
   where id = req.id;

  -- 承認: その日を本人の提出対象から外す（出勤予定に入っていた日も外れる）
  if target_approve then
    select id into existing from public.performance_submission_exceptions
     where organization_id = req.organization_id and member_id = req.member_id
       and work_date = req.leave_date and deleted_at is null;
    if existing is null then
      insert into public.performance_submission_exceptions
        (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
      values
        (req.organization_id, req.member_id, req.leave_date, false, '希望休（承認）', auth.uid(), auth.uid());
    else
      update public.performance_submission_exceptions
         set is_required = false, note = '希望休（承認）', updated_by = auth.uid()
       where id = existing;
    end if;
  end if;

  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (
    req.organization_id, auth.uid(),
    case when target_approve then 'leave_request.approved' else 'leave_request.rejected' end,
    'performance_leave_request', req.id::text,
    jsonb_build_object('status', 'pending', 'member_id', req.member_id, 'leave_date', req.leave_date),
    jsonb_build_object('status', case when target_approve then 'approved' else 'rejected' end, 'note', note)
  );

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.decide_leave_request is
  '希望休を承認・却下する（049）。「希望休に対応する」の人。承認すると提出対象から外す。自分の分はオーナーのほかは決められない。';

-- -----------------------------------------------------------------------------
-- 5. 画面・API から呼ぶ入口と権限
-- -----------------------------------------------------------------------------

create or replace function public.submit_leave_request(target_organization_id uuid, target_dates date[], target_reason text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.submit_leave_request(target_organization_id, target_dates, target_reason);
$$;

create or replace function public.decide_leave_request(target_request_id uuid, target_approve boolean, target_note text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.decide_leave_request(target_request_id, target_approve, target_note);
$$;

revoke execute on function app.submit_leave_request(uuid, date[], text) from public, anon;
revoke execute on function public.submit_leave_request(uuid, date[], text) from public, anon;
revoke execute on function app.decide_leave_request(uuid, boolean, text) from public, anon;
revoke execute on function public.decide_leave_request(uuid, boolean, text) from public, anon;
grant execute on function app.submit_leave_request(uuid, date[], text) to authenticated;
grant execute on function public.submit_leave_request(uuid, date[], text) to authenticated;
grant execute on function app.decide_leave_request(uuid, boolean, text) to authenticated;
grant execute on function public.decide_leave_request(uuid, boolean, text) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 051_shift_sheet_link.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 051. シフト表とスプレッドシートの連携（2026-12-04。ADR 0038。Vertex の 052 と同じ）
--
-- 【利用者の指示 2026-12-04】
--   「シフトは基本的に各社スプシで管理している場合が多くそれを自動で読み取り反映できるような機能があると最強です。
--    そこに今ではLINEや口頭で行っている希望休の提出をRakumyからでき、管理者以上がシフトに反映できるようになればいい」
--   確かめたこと: スプレッドシートは会社が Rakumy のサービスアカウントに編集者として共有する（案 a）／
--   Rakumy の画面だけで完結させる（案 A）／元本と Vertex の両方
--
-- 【この migration ですること】
--   1. 会社ごとのシフト表のスプレッドシート（organization_settings.performance_shift_sheet）を、
--      「シフトを取り込む」の人が保存できるようにする（app.save_shift_sheet_source）
--   2. 承認した希望休をスプレッドシートに書き込んだ結果を、申請の行に残す（sheet_status・sheet_note・sheet_checked_at）
--      書くのは app.record_leave_sheet_result だけ（「希望休に対応する」の人。承認済みの申請だけ）
--   3. シフト表を取り込み直しても、承認した希望休の日は休みのまま残す（app.import_shift_schedules を作り直す）
--      これまでは取り込むと「希望休（承認）」のメモ付きの予定が消えていた（ADR 0035 の制限）
--
-- スプレッドシートを読む・書くのはアプリ（サーバー）。DB は設定と結果を持つだけ。
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 希望休の申請に、スプレッドシートへの書き込みの結果を持たせる
-- -----------------------------------------------------------------------------

alter table public.performance_leave_requests
  add column if not exists sheet_status text,
  add column if not exists sheet_note text,
  add column if not exists sheet_checked_at timestamptz;

alter table public.performance_leave_requests
  drop constraint if exists performance_leave_requests_sheet_status;
alter table public.performance_leave_requests
  add constraint performance_leave_requests_sheet_status
  check (sheet_status is null or sheet_status in ('written', 'conflict', 'failed'));

comment on column public.performance_leave_requests.sheet_status is
  'スプレッドシートへの書き込み（051）。written = 休みにした（もともと休みも含む）／conflict = 出勤の記号があり上書きしていない／failed = 書けなかった（シートが無い・名前が当たらない・通信など）。null = まだ書いていない・連携なし';

create or replace function app.record_leave_sheet_result(
  target_request_id uuid,
  target_status text,
  target_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req public.performance_leave_requests%rowtype;
begin
  select * into req from public.performance_leave_requests where id = target_request_id for update;
  if not found or not app.is_member(req.organization_id) then
    return jsonb_build_object('ok', false, 'reason', 'request_not_found');
  end if;
  if not app.has_capability(req.organization_id, 'performance.leave') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if req.status <> 'approved' then
    return jsonb_build_object('ok', false, 'reason', 'not_approved');
  end if;
  if target_status is null or target_status not in ('written', 'conflict', 'failed') then
    return jsonb_build_object('ok', false, 'reason', 'status_invalid');
  end if;

  update public.performance_leave_requests
     set sheet_status = target_status,
         sheet_note = left(nullif(btrim(coalesce(target_note, '')), ''), 300),
         sheet_checked_at = now(),
         updated_by = auth.uid()
   where id = req.id;

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.record_leave_sheet_result is
  '承認した希望休をスプレッドシートに書き込んだ結果を残す（051）。「希望休に対応する」の人。承認済みの申請だけ。';

create or replace function public.record_leave_sheet_result(target_request_id uuid, target_status text, target_note text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.record_leave_sheet_result(target_request_id, target_status, target_note);
$$;

revoke execute on function app.record_leave_sheet_result(uuid, text, text) from public, anon;
revoke execute on function public.record_leave_sheet_result(uuid, text, text) from public, anon;
grant execute on function app.record_leave_sheet_result(uuid, text, text) to authenticated;
grant execute on function public.record_leave_sheet_result(uuid, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 会社ごとのシフト表のスプレッドシート
--
--   { "spreadsheet_id": "...", "sheet_name": "{month}月" | null, "leave_symbol": "休" }
--   会社設定は本来オーナーだけが書く。シフトの取り込みの指定（049）と同じく、この 1 項目だけは
--   「シフトを取り込む」の人が書ける。形は src/modules/organizations/settings.ts が確かめる。
-- -----------------------------------------------------------------------------

create or replace function app.save_shift_sheet_source(target_organization_id uuid, source jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org uuid := target_organization_id;
begin
  if not app.is_member(org) then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.shift') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if source is null or jsonb_typeof(source) not in ('object', 'null') then
    return jsonb_build_object('ok', false, 'reason', 'source_invalid');
  end if;
  if octet_length(source::text) > 4096 then
    return jsonb_build_object('ok', false, 'reason', 'source_invalid');
  end if;

  insert into public.organization_settings (organization_id, key, value, updated_by)
  values (org, 'performance_shift_sheet', source, auth.uid())
  on conflict (organization_id, key) do update
    set value = excluded.value, updated_by = excluded.updated_by;

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.save_shift_sheet_source is
  'シフト表のスプレッドシート（ID・シート名・希望休の記号）を会社ごとに保存する（051）。「シフトを取り込む」の人。null で連携をやめる。';

create or replace function public.save_shift_sheet_source(target_organization_id uuid, source jsonb)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_shift_sheet_source(target_organization_id, source);
$$;

revoke execute on function app.save_shift_sheet_source(uuid, jsonb) from public, anon;
revoke execute on function public.save_shift_sheet_source(uuid, jsonb) from public, anon;
grant execute on function app.save_shift_sheet_source(uuid, jsonb) to authenticated;
grant execute on function public.save_shift_sheet_source(uuid, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. シフト表の取り込み（049 の作り直し）
--   承認した希望休の日は、表で出勤になっていても休み（「希望休（承認）」のメモ付きの対象外）のまま残す。
--   結果に leave_kept（表では出勤だったが希望休を優先した日数）を足した。ほかは 049 と同じ。
-- -----------------------------------------------------------------------------

create or replace function app.import_shift_schedules(
  target_organization_id uuid,
  target_year            integer,
  target_month           integer,
  entries                jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org           uuid := target_organization_id;
  actor_id      uuid;
  actor_role    app.member_role;
  month_start   date;
  month_end     date;
  weekday_names text[] := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  entry         jsonb;
  member_id_    uuid;
  seen          uuid[] := '{}'::uuid[];
  raw_date      jsonb;
  chosen        date[];
  setting       public.performance_submission_settings%rowtype;
  day_          date;
  wants         boolean;
  weekday_due   boolean;
  member_days   integer;
  total_days    integer := 0;
  member_count  integer := 0;
  on_leave      boolean;
  kept_total    integer := 0;
begin
  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.shift') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;
  month_start := make_date(target_year, target_month, 1);
  month_end   := (month_start + interval '1 month' - interval '1 day')::date;

  if entries is null or jsonb_typeof(entries) <> 'array' or jsonb_array_length(entries) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
  end if;
  if jsonb_array_length(entries) > 1000 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_entries');
  end if;

  -- 先にすべて確かめる（会社のメンバーか・利用中か・同じ人が 2 回ないか・日付がその月か）
  for entry in select value from jsonb_array_elements(entries) loop
    if jsonb_typeof(entry) <> 'object'
       or jsonb_typeof(entry -> 'member_id') <> 'string'
       or jsonb_typeof(entry -> 'dates') <> 'array' then
      return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
    end if;
    begin
      member_id_ := (entry ->> 'member_id')::uuid;
    exception when invalid_text_representation then
      return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
    end;
    if member_id_ = any (seen) then
      return jsonb_build_object('ok', false, 'reason', 'duplicate_member');
    end if;
    seen := seen || member_id_;
    if not exists (
      select 1 from public.organization_members m
       where m.id = member_id_ and m.organization_id = org and m.deleted_at is null and m.is_active
    ) then
      return jsonb_build_object('ok', false, 'reason', 'member_not_found');
    end if;
    for raw_date in select value from jsonb_array_elements(entry -> 'dates') loop
      if jsonb_typeof(raw_date) <> 'string' or (raw_date #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' then
        return jsonb_build_object('ok', false, 'reason', 'date_invalid');
      end if;
      begin
        day_ := (raw_date #>> '{}')::date;
      exception when others then
        return jsonb_build_object('ok', false, 'reason', 'date_invalid');
      end;
      if day_ < month_start or day_ > month_end then
        return jsonb_build_object('ok', false, 'reason', 'date_out_of_month');
      end if;
    end loop;
  end loop;

  -- 書く（出勤予定の画面と同じ決まり。023 の set_submission_schedule の書き方を写した）
  for entry in select value from jsonb_array_elements(entries) loop
    member_id_ := (entry ->> 'member_id')::uuid;
    select coalesce(array_agg(distinct (d #>> '{}')::date), '{}'::date[]) into chosen
      from jsonb_array_elements(entry -> 'dates') as d;

    setting := null;
    select * into setting from public.performance_submission_settings
     where organization_id = org and member_id = member_id_;

    member_days := 0;
    for day_ in select generate_series(month_start, month_end, interval '1 day')::date loop
      wants := day_ = any (chosen);
      weekday_due := setting.id is not null
                     and setting.is_required
                     and not coalesce(setting.uses_schedule, false)
                     and weekday_names[extract(isodow from day_)::integer] = any (setting.weekdays);

      -- 承認した希望休の日は、表で出勤になっていても休みのまま（希望休のメモも残す。051）
      on_leave := exists (
        select 1 from public.performance_leave_requests l
         where l.organization_id = org and l.member_id = member_id_
           and l.leave_date = day_ and l.status = 'approved'
      );

      if on_leave then
        if wants then
          kept_total := kept_total + 1;
        end if;
        update public.performance_submission_exceptions
           set is_required = false, note = '希望休（承認）', deleted_at = null, updated_by = auth.uid()
         where organization_id = org and member_id = member_id_ and work_date = day_;
        if not found then
          insert into public.performance_submission_exceptions
            (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
          values (org, member_id_, day_, false, '希望休（承認）', auth.uid(), auth.uid());
        end if;
      elsif wants then
        member_days := member_days + 1;
        update public.performance_submission_exceptions
           set is_required = true, note = null, deleted_at = null, updated_by = auth.uid()
         where organization_id = org and member_id = member_id_ and work_date = day_;
        if not found then
          insert into public.performance_submission_exceptions
            (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
          values (org, member_id_, day_, true, null, auth.uid(), auth.uid());
        end if;
      elsif weekday_due then
        -- 曜日では対象になる日だが、シフトでは休み。明示的に「対象外」を残す
        update public.performance_submission_exceptions
           set is_required = false, note = null, deleted_at = null, updated_by = auth.uid()
         where organization_id = org and member_id = member_id_ and work_date = day_;
        if not found then
          insert into public.performance_submission_exceptions
            (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
          values (org, member_id_, day_, false, null, auth.uid(), auth.uid());
        end if;
      else
        update public.performance_submission_exceptions
           set deleted_at = now(), updated_by = auth.uid()
         where organization_id = org and member_id = member_id_
           and work_date = day_ and deleted_at is null;
      end if;
    end loop;

    total_days := total_days + member_days;
    member_count := member_count + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', target_year,
    'month', target_month,
    'members', member_count,
    'required_days', total_days,
    'leave_kept', kept_total
  );
end;
$$;

comment on function app.import_shift_schedules is
  'シフト表の取り込み（049・051）。1 か月ぶんを、渡した人の分だけ置き換える。承認した希望休の日は休みのまま残す。「シフトを取り込む」の人。1 人でも不正なら何も書かない。';

-- ═══════════════════════════════════════════════════════════════════════
-- 052_performance_site_reports.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 052. 店舗の実績（店舗の日報。2026-12-08。ADR 0039。Vertex の 053 と同じ）
--
-- 【利用者の指示 2026-12-08】
--   「日報をフォームから毎日入力できるが、入力しているのは個人実績で、店舗実績を見える化したい。
--    個人フォームの横に店舗実績欄を追加し誰でも入力できるようにしたい。
--    集計の欄に個人とは別で店舗ごとに実績を見える化したい」
--   確かめたこと: 項目は個人と同じ／同じ店舗・同じ日は上書き（前の数字と入れた人は記録に残す）／
--   店舗の集計は店舗実績欄の数字だけで出す（個人の日報の合計は使わない）／元本と Vertex の両方
--
-- 「店舗」はアプリの「現場」（performance_sites）。1 行 = 1 店舗の 1 日。
-- 項目は個人の明細（performance_entries）と同じ 10 枠（MNP・新規・UP・クレカ・でんき・光・追加 1〜4）。
-- 店舗のキャリアで使わない項目は 0 しか入れられない（個人と同じ）。
--
-- 会社設定 performance_store_reports_enabled（既定 false）で使う会社だけに出す。
-- 書き込みは関数 app.save_site_report だけ。何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 表
-- -----------------------------------------------------------------------------

create table if not exists public.performance_site_reports (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  -- site_id は carrier_id との複合で張る（明細と同じ。店舗のキャリアと必ず合う）
  site_id         uuid not null,
  carrier_id      uuid not null references public.performance_carriers (id) on delete restrict,
  work_date       date not null,
  mnp_count    integer not null default 0,
  new_count    integer not null default 0,
  up_count     integer not null default 0,
  card_count   integer not null default 0,
  denki_count  integer not null default 0,
  hikari_count integer not null default 0,
  extra1_count integer not null default 0,
  extra2_count integer not null default 0,
  extra3_count integer not null default 0,
  extra4_count integer not null default 0,
  note         text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  created_by   uuid references public.users (id),
  updated_by   uuid references public.users (id),
  constraint performance_site_reports_site_carrier_fk
    foreign key (site_id, carrier_id)
    references public.performance_sites (id, carrier_id) on delete restrict,
  constraint performance_site_reports_unique unique (site_id, work_date),
  constraint performance_site_reports_date_floor check (work_date >= date '2020-01-01'),
  -- 店舗の 1 日の件数。個人（0〜999）より大きくなるので上限を広げる
  constraint performance_site_reports_counts_range check (
    mnp_count between 0 and 99999 and new_count between 0 and 99999 and up_count between 0 and 99999
    and card_count between 0 and 99999 and denki_count between 0 and 99999 and hikari_count between 0 and 99999
    and extra1_count between 0 and 99999 and extra2_count between 0 and 99999
    and extra3_count between 0 and 99999 and extra4_count between 0 and 99999
  ),
  constraint performance_site_reports_note_length check (note is null or char_length(note) <= 500)
);

comment on table public.performance_site_reports is
  '店舗（現場）の 1 日の実績（053・ADR 0039）。1 店舗 1 日 1 行。誰でも入れられ、あとから入れた数字で上書きする（前の数字は監査ログ）。店舗の集計はこの表だけで出す。';

create index if not exists performance_site_reports_org_date_idx
  on public.performance_site_reports (organization_id, work_date);

drop trigger if exists performance_site_reports_set_updated_at on public.performance_site_reports;
create trigger performance_site_reports_set_updated_at
  before update on public.performance_site_reports
  for each row execute function app.set_updated_at();

alter table public.performance_site_reports enable row level security;
alter table public.performance_site_reports force row level security;
revoke all on public.performance_site_reports from anon, authenticated;
-- 書き込みは関数だけ（店舗のキャリアで使う項目か・入れられる日かを確かめるため）
grant select on public.performance_site_reports to authenticated;

-- 見るのは会社の全員（入力欄に、すでに入っている数字を出すため。店舗の数字で、個人の数字ではない）
drop policy if exists performance_site_reports_select on public.performance_site_reports;
create policy performance_site_reports_select on public.performance_site_reports
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- -----------------------------------------------------------------------------
-- 2. 店舗の実績を入れる・上書きする
--   target_counts: {"mnp": 3, "new": 1, ...}（無い項目は 0）
--   入れられる人: 実績を登録できる人（performance.create）。会社設定で使う会社だけ
--   入れられる日: 未来は不可。代理入力できる人（performance.proxy）以外は、個人の新規登録と同じ日数まで
-- -----------------------------------------------------------------------------

create or replace function app.save_site_report(
  target_site_id uuid,
  target_work_date date,
  target_counts jsonb,
  target_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  site      public.performance_sites%rowtype;
  carrier   public.performance_carriers%rowtype;
  previous  public.performance_site_reports%rowtype;
  enabled   boolean;
  item      text;
  n         integer;
  counts    jsonb := '{}'::jsonb;
  note_     text := nullif(btrim(coalesce(target_note, '')), '');
  saved_id  uuid;
begin
  select * into site from public.performance_sites where id = target_site_id and deleted_at is null;
  if not found or not app.is_member(site.organization_id) then
    return jsonb_build_object('ok', false, 'reason', 'site_not_found');
  end if;

  enabled := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                        where organization_id = site.organization_id and key = 'performance_store_reports_enabled'), false);
  if not enabled then
    return jsonb_build_object('ok', false, 'reason', 'disabled');
  end if;
  if not app.has_capability(site.organization_id, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_work_date is null or target_work_date < date '2020-01-01' then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  if not app.has_capability(site.organization_id, 'performance.proxy')
     and app.today_jst() - target_work_date > app.performance_submit_window_days() then
    return jsonb_build_object('ok', false, 'reason', 'window_closed');
  end if;

  if target_counts is null or jsonb_typeof(target_counts) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'counts_invalid');
  end if;
  if note_ is not null and char_length(note_) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'note_too_long');
  end if;

  select * into carrier from public.performance_carriers where id = site.carrier_id;

  -- 10 項目を確かめる（数・範囲・店舗のキャリアで使う項目か）
  foreach item in array array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4'] loop
    if target_counts ? item and jsonb_typeof(target_counts -> item) not in ('number', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item);
    end if;
    begin
      n := coalesce((target_counts ->> item)::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item);
    end;
    if n < 0 or n > 99999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'item', item);
    end if;
    if n > 0 and not coalesce((to_jsonb(carrier) ->> ('uses_' || item))::boolean, false) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used', 'item', item);
    end if;
    counts := counts || jsonb_build_object(item, n);
  end loop;

  select * into previous from public.performance_site_reports
   where site_id = site.id and work_date = target_work_date
   for update;

  insert into public.performance_site_reports (
    organization_id, site_id, carrier_id, work_date,
    mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
    extra1_count, extra2_count, extra3_count, extra4_count,
    note, created_by, updated_by
  ) values (
    site.organization_id, site.id, site.carrier_id, target_work_date,
    (counts ->> 'mnp')::int, (counts ->> 'new')::int, (counts ->> 'up')::int,
    (counts ->> 'card')::int, (counts ->> 'denki')::int, (counts ->> 'hikari')::int,
    (counts ->> 'extra1')::int, (counts ->> 'extra2')::int, (counts ->> 'extra3')::int, (counts ->> 'extra4')::int,
    note_, auth.uid(), auth.uid()
  )
  on conflict (site_id, work_date) do update set
    carrier_id = excluded.carrier_id,
    mnp_count = excluded.mnp_count, new_count = excluded.new_count, up_count = excluded.up_count,
    card_count = excluded.card_count, denki_count = excluded.denki_count, hikari_count = excluded.hikari_count,
    extra1_count = excluded.extra1_count, extra2_count = excluded.extra2_count,
    extra3_count = excluded.extra3_count, extra4_count = excluded.extra4_count,
    note = excluded.note, updated_by = auth.uid()
  returning id into saved_id;

  -- 上書きしたら、前の数字と入れた人を残す（誰がいつ何を何に変えたか）
  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (
    site.organization_id, auth.uid(),
    case when previous.id is null then 'performance.site_report_created' else 'performance.site_report_updated' end,
    'performance_site', site.id::text,
    case when previous.id is null then null else jsonb_build_object(
      'work_date', previous.work_date, 'note', previous.note, 'updated_by', previous.updated_by,
      'counts', jsonb_build_object(
        'mnp', previous.mnp_count, 'new', previous.new_count, 'up', previous.up_count,
        'card', previous.card_count, 'denki', previous.denki_count, 'hikari', previous.hikari_count,
        'extra1', previous.extra1_count, 'extra2', previous.extra2_count,
        'extra3', previous.extra3_count, 'extra4', previous.extra4_count)) end,
    jsonb_build_object('work_date', target_work_date, 'note', note_, 'counts', counts)
  );

  return jsonb_build_object('ok', true, 'id', saved_id, 'overwritten', previous.id is not null);
end;
$$;

comment on function app.save_site_report is
  '店舗（現場）の 1 日の実績を入れる・上書きする（052）。実績を登録できる人なら誰でも。会社設定で使う会社だけ。上書きした前の数字は監査ログに残す。';

create or replace function public.save_site_report(target_site_id uuid, target_work_date date, target_counts jsonb, target_note text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_site_report(target_site_id, target_work_date, target_counts, target_note);
$$;

revoke execute on function app.save_site_report(uuid, date, jsonb, text) from public, anon;
revoke execute on function public.save_site_report(uuid, date, jsonb, text) from public, anon;
grant execute on function app.save_site_report(uuid, date, jsonb, text) to authenticated;
grant execute on function public.save_site_report(uuid, date, jsonb, text) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 053_site_reports_booth_and_access.sql
-- ═══════════════════════════════════════════════════════════════════════

-- =============================================================================
-- 053. 店舗の実績: ブースの欄と、見る・直す人の権限（2026-12-08。ADR 0041。Vertex の 054 と同じ）
--
-- 【利用者の指示 2026-12-08】
--   「店舗ごとのフォームで新規とMNPだけ入力欄を二つ設けて全体とブースの二つにして欲しいです。
--    ただ全体の中にブースの数字がある感じなので足したりはせずに数字だけ出す感じになります」
--   「編集できるのは権限がある人のみです。閲覧も権限つきで全員が見えるのは避けてください」
--   確かめたこと: 入れるのは全員可能、見られる人は役職で分ける
--
-- 【この migration ですること】
--   1. MNP と新規に「うちブース」の列を足す（全体に含まれる数。足し合わせない。ブース ≦ 全体）
--   2. できることに 2 つ足す（30 → 32 項目）
--        performance.store_view … 店舗の実績を見る（入力欄の数字・「全体」の店舗別・「店舗」タブ）
--        performance.store_edit … 店舗の実績を直す（入力済みの日の上書き・過去の日の入力）。見るも一緒に付く
--      役職の無い人の既定は管理者以上（047 の app.capability_default のとおり）
--   3. 見えるのは store_view の人だけにする（052 では会社の全員だった）
--   4. app.save_site_report を作り直す
--        まだ入っていない日 … 実績を登録できる人なら誰でも（今日と、個人の新規登録と同じ日数まで）
--        入力済みの日の上書き・それより前の日 … store_edit の人だけ
--
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ブースの列
-- -----------------------------------------------------------------------------

alter table public.performance_site_reports
  add column if not exists mnp_booth_count integer not null default 0,
  add column if not exists new_booth_count integer not null default 0;

alter table public.performance_site_reports
  drop constraint if exists performance_site_reports_booth_range;
alter table public.performance_site_reports
  add constraint performance_site_reports_booth_range check (
    mnp_booth_count between 0 and 99999 and new_booth_count between 0 and 99999
    and mnp_booth_count <= mnp_count and new_booth_count <= new_count
  );

comment on column public.performance_site_reports.mnp_booth_count is
  'MNP のうちブースの数（053）。mnp_count（全体）に含まれる。足し合わせない';
comment on column public.performance_site_reports.new_booth_count is
  '新規のうちブースの数（053）。new_count（全体）に含まれる。足し合わせない';

-- -----------------------------------------------------------------------------
-- 2. できることの一覧と引き継ぎ（050 の内容に 2 つ足す）
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission',
    'performance.shift', 'performance.leave',
    'performance.store_view', 'performance.store_edit',
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'expense.proxy', 'settlement.execute']::text[])
      or (cap = 'expense.create' and caps && array['expense.approve', 'expense.proxy']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send', 'invoice.payment']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[])
      or (cap = 'email.view' and caps && array['invoice.send']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.create' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.shift' and caps && array['performance.submission']::text[])
      -- 店舗の実績を直す人は、直す前の数字が見えないと直せない（053）
      or (cap = 'performance.store_view' and caps && array['performance.store_edit']::text[])
      -- 明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
      or (cap = 'payslip.view_all' and caps && array['payslip.manage', 'payroll.year_end']::text[])
      or (cap = 'payroll.profile' and caps && array['payslip.manage', 'payroll.year_end']::text[]);
$$;

-- -----------------------------------------------------------------------------
-- 3. 見えるのは「店舗の実績を見る」の人だけ
-- -----------------------------------------------------------------------------

drop policy if exists performance_site_reports_select on public.performance_site_reports;
create policy performance_site_reports_select on public.performance_site_reports
  for select to authenticated
  using ((select app.has_capability(organization_id, 'performance.store_view')));

-- -----------------------------------------------------------------------------
-- 4. 入れる・直す（052 の作り直し）
--   target_counts に mnp_booth・new_booth（全体に含まれる数）を足した
-- -----------------------------------------------------------------------------

create or replace function app.save_site_report(
  target_site_id uuid,
  target_work_date date,
  target_counts jsonb,
  target_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  site      public.performance_sites%rowtype;
  carrier   public.performance_carriers%rowtype;
  previous  public.performance_site_reports%rowtype;
  enabled   boolean;
  item      text;
  n         integer;
  counts    jsonb := '{}'::jsonb;
  note_     text := nullif(btrim(coalesce(target_note, '')), '');
  saved_id  uuid;
  can_edit  boolean;
  booth     integer;
begin
  select * into site from public.performance_sites where id = target_site_id and deleted_at is null;
  if not found or not app.is_member(site.organization_id) then
    return jsonb_build_object('ok', false, 'reason', 'site_not_found');
  end if;

  enabled := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                        where organization_id = site.organization_id and key = 'performance_store_reports_enabled'), false);
  if not enabled then
    return jsonb_build_object('ok', false, 'reason', 'disabled');
  end if;
  -- 直せる人（入力済みの日の上書き・過去の日）と、入れられる人（まだ入っていない日）（053）
  can_edit := app.has_capability(site.organization_id, 'performance.store_edit');
  if not can_edit and not app.has_capability(site.organization_id, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_work_date is null or target_work_date < date '2020-01-01' then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  if not can_edit
     and app.today_jst() - target_work_date > app.performance_submit_window_days() then
    return jsonb_build_object('ok', false, 'reason', 'window_closed');
  end if;

  if target_counts is null or jsonb_typeof(target_counts) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'counts_invalid');
  end if;
  if note_ is not null and char_length(note_) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'note_too_long');
  end if;

  select * into carrier from public.performance_carriers where id = site.carrier_id;

  -- 10 項目を確かめる（数・範囲・店舗のキャリアで使う項目か）
  foreach item in array array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4'] loop
    if target_counts ? item and jsonb_typeof(target_counts -> item) not in ('number', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item);
    end if;
    begin
      n := coalesce((target_counts ->> item)::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item);
    end;
    if n < 0 or n > 99999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'item', item);
    end if;
    if n > 0 and not coalesce((to_jsonb(carrier) ->> ('uses_' || item))::boolean, false) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used', 'item', item);
    end if;
    counts := counts || jsonb_build_object(item, n);
  end loop;

  -- うちブース（MNP・新規だけ。全体に含まれる数なので、全体を超えない。053）
  foreach item in array array['mnp', 'new'] loop
    if target_counts ? (item || '_booth') and jsonb_typeof(target_counts -> (item || '_booth')) not in ('number', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item || '_booth');
    end if;
    begin
      booth := coalesce((target_counts ->> (item || '_booth'))::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item || '_booth');
    end;
    if booth < 0 or booth > 99999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'item', item || '_booth');
    end if;
    if booth > (counts ->> item)::int then
      return jsonb_build_object('ok', false, 'reason', 'booth_over_total', 'item', item || '_booth');
    end if;
    counts := counts || jsonb_build_object(item || '_booth', booth);
  end loop;

  select * into previous from public.performance_site_reports
   where site_id = site.id and work_date = target_work_date
   for update;

  -- 入力済みの日を直せるのは「店舗の実績を直す」の人だけ（053。前の数字も見せない）
  if previous.id is not null and not can_edit then
    return jsonb_build_object('ok', false, 'reason', 'already_entered');
  end if;

  insert into public.performance_site_reports (
    organization_id, site_id, carrier_id, work_date,
    mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
    extra1_count, extra2_count, extra3_count, extra4_count,
    mnp_booth_count, new_booth_count,
    note, created_by, updated_by
  ) values (
    site.organization_id, site.id, site.carrier_id, target_work_date,
    (counts ->> 'mnp')::int, (counts ->> 'new')::int, (counts ->> 'up')::int,
    (counts ->> 'card')::int, (counts ->> 'denki')::int, (counts ->> 'hikari')::int,
    (counts ->> 'extra1')::int, (counts ->> 'extra2')::int, (counts ->> 'extra3')::int, (counts ->> 'extra4')::int,
    (counts ->> 'mnp_booth')::int, (counts ->> 'new_booth')::int,
    note_, auth.uid(), auth.uid()
  )
  on conflict (site_id, work_date) do update set
    carrier_id = excluded.carrier_id,
    mnp_count = excluded.mnp_count, new_count = excluded.new_count, up_count = excluded.up_count,
    card_count = excluded.card_count, denki_count = excluded.denki_count, hikari_count = excluded.hikari_count,
    extra1_count = excluded.extra1_count, extra2_count = excluded.extra2_count,
    extra3_count = excluded.extra3_count, extra4_count = excluded.extra4_count,
    mnp_booth_count = excluded.mnp_booth_count, new_booth_count = excluded.new_booth_count,
    note = excluded.note, updated_by = auth.uid()
  -- 直せない人が同時に入れたときに上書きしない（先に入った方を残す）
  where can_edit
  returning id into saved_id;

  if saved_id is null then
    return jsonb_build_object('ok', false, 'reason', 'already_entered');
  end if;

  -- 上書きしたら、前の数字と入れた人を残す（誰がいつ何を何に変えたか）
  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (
    site.organization_id, auth.uid(),
    case when previous.id is null then 'performance.site_report_created' else 'performance.site_report_updated' end,
    'performance_site', site.id::text,
    case when previous.id is null then null else jsonb_build_object(
      'work_date', previous.work_date, 'note', previous.note, 'updated_by', previous.updated_by,
      'counts', jsonb_build_object(
        'mnp', previous.mnp_count, 'new', previous.new_count, 'up', previous.up_count,
        'card', previous.card_count, 'denki', previous.denki_count, 'hikari', previous.hikari_count,
        'extra1', previous.extra1_count, 'extra2', previous.extra2_count,
        'extra3', previous.extra3_count, 'extra4', previous.extra4_count,
        'mnp_booth', previous.mnp_booth_count, 'new_booth', previous.new_booth_count)) end,
    jsonb_build_object('work_date', target_work_date, 'note', note_, 'counts', counts)
  );

  return jsonb_build_object('ok', true, 'id', saved_id, 'overwritten', previous.id is not null);
end;
$$;

comment on function app.save_site_report is
  '店舗（現場）の 1 日の実績を入れる・直す（052・053）。まだ入っていない日は実績を登録できる人なら誰でも。入力済みの日・過去の日は「店舗の実績を直す」の人だけ。上書きした前の数字は監査ログに残す。';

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
    '参考（構築の直後は 0 社）'
) as checks
order by sort;
