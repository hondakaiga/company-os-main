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
