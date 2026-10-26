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
