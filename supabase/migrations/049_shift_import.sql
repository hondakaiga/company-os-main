-- =============================================================================
-- 049. シフト表の取り込み（2026-11-30。ADR 0035）
--
-- 【利用者の指示 2026-11-28〜30】
--   「シフト管理ですが、既存でスプシ等で管理している会社が多いです。
--    その内容を手動でいいので連携させ読み取りカレンダーに反映させたい」
--   「各会社によって項目名は違うと感じています」
--   確かめたこと: 現場は入れない（出勤か休みかだけ）／元本と Vertex の両方／役職で付ける／
--   表の読み方の指定は会社ごとに覚える／空欄の日は休み／
--   「提出設定・全員の出勤予定を決める」の人には自動で付ける
--
-- 【仕組み】
--   スプレッドシートからコピーした表を、画面（ブラウザ）で読み取って「誰の何日が出勤か」に直す。
--   表の形・記号・名前の当て方は会社ごとに違うので、画面で選んでもらい、その指定を会社ごとに覚える
--   （organization_settings の performance_shift_import_preset）。
--   DB に届くのは「人ごとの出勤日」だけ。1 か月ぶんを、表に載っている人の分だけ丸ごと置き換える。
--   置き換えの決まりは出勤予定の画面（023 の set_submission_schedule）と同じ:
--   保存したあとの対象日 = 渡した日。曜日で決める人の、曜日では対象になる休みの日には「対象外」を残す。
--
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. できること「シフトを取り込む（全員の出勤予定を入れる）」
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission',
    'performance.shift',
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

-- 「提出設定・全員の出勤予定を決める」の人は、今でも全員の出勤予定を 1 人ずつ入れられる。
-- 同じことをまとめてするだけなので、シフトの取り込みも一緒に付ける（利用者の回答 2026-11-30）
create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'expense.proxy', 'settlement.execute']::text[])
      or (cap = 'expense.create' and caps && array['expense.approve', 'expense.proxy']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send', 'invoice.payment']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[])
      or (cap = 'email.view' and caps && array['invoice.send']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.create' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.shift' and caps && array['performance.submission']::text[])
      -- 明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
      or (cap = 'payslip.view_all' and caps && array['payslip.manage', 'payroll.year_end']::text[])
      or (cap = 'payroll.profile' and caps && array['payslip.manage', 'payroll.year_end']::text[]);
$$;

-- -----------------------------------------------------------------------------
-- 2. 取り込み（1 か月ぶん・表に載っている人の分を置き換える）
--
--   entries: [{ "member_id": "<uuid>", "dates": ["2026-12-01", ...] }, ...]
--   すべて確かめてから書く。1 人でも不正なら何も書かない（関数全体が 1 つのトランザクション）。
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

      if wants then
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
    'required_days', total_days
  );
end;
$$;

comment on function app.import_shift_schedules is
  'シフト表の取り込み（049）。1 か月ぶんを、渡した人の分だけ置き換える。「シフトを取り込む」の人。1 人でも不正なら何も書かない。';

create or replace function public.import_shift_schedules(
  target_organization_id uuid, target_year integer, target_month integer, entries jsonb
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.import_shift_schedules(target_organization_id, target_year, target_month, entries);
$$;

revoke execute on function app.import_shift_schedules(uuid, integer, integer, jsonb) from public, anon;
revoke execute on function public.import_shift_schedules(uuid, integer, integer, jsonb) from public, anon;
grant execute on function app.import_shift_schedules(uuid, integer, integer, jsonb) to authenticated;
grant execute on function public.import_shift_schedules(uuid, integer, integer, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 表の読み方の指定を会社ごとに覚える
--
--   会社設定は本来オーナーだけが書く。この 1 項目だけは、取り込む人が書けるようにする
--   （来月は誰が取り込んでも、同じ指定が最初から入っているように）。
--   中身は画面が組み立てる（人の並び・記号ごとの出勤／休み・表の名前とメンバーの対応）。
--   形は src/modules/organizations/settings.ts が確かめ、壊れていれば既定値（指定なし）に戻る。
-- -----------------------------------------------------------------------------

create or replace function app.save_shift_import_preset(target_organization_id uuid, preset jsonb)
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
  if preset is null or jsonb_typeof(preset) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'preset_invalid');
  end if;
  if octet_length(preset::text) > 65536 then
    return jsonb_build_object('ok', false, 'reason', 'preset_too_large');
  end if;

  insert into public.organization_settings (organization_id, key, value, updated_by)
  values (org, 'performance_shift_import_preset', preset, auth.uid())
  on conflict (organization_id, key) do update
    set value = excluded.value, updated_by = excluded.updated_by;

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.save_shift_import_preset is
  'シフト表の読み方の指定を会社ごとに覚える（049）。「シフトを取り込む」の人が書ける唯一の会社設定。';

create or replace function public.save_shift_import_preset(target_organization_id uuid, preset jsonb)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_shift_import_preset(target_organization_id, preset);
$$;

revoke execute on function app.save_shift_import_preset(uuid, jsonb) from public, anon;
revoke execute on function public.save_shift_import_preset(uuid, jsonb) from public, anon;
grant execute on function app.save_shift_import_preset(uuid, jsonb) to authenticated;
grant execute on function public.save_shift_import_preset(uuid, jsonb) to authenticated;
