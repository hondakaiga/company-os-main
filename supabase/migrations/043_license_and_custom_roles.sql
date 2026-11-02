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
