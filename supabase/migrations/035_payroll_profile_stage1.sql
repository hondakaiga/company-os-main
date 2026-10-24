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
