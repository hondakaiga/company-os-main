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
