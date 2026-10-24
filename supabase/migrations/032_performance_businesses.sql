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
