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
