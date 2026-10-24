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
