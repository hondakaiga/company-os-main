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
