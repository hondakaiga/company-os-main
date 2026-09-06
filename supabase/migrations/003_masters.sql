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
