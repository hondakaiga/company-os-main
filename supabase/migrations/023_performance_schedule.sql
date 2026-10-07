-- =============================================================================
-- 023. 出勤予定をまとめて入れられるようにする
--
-- 【なぜ必要になったか】
--   018 の提出設定は「人 × 曜日」で提出対象を決める。
--   019 で「人 × 日」の例外を足したが、これは曜日で決まる人の
--   ときどきの休みを拾うためのものだった。
--
--   先方に確認したところ（2026-10-07）、
--   **全員が固定曜日ではなく**、数日続けて出勤して 1〜2 日休む形で、
--   その並びは週ごとに変わる、という回答だった。
--   つまり曜日ではひとりも決められない。
--
--   このまま 019 の例外だけで運用すると、管理者が毎日 1 件ずつ
--   「この人のこの日は対象外」を押し続けることになる。
--   先方からも「手間が大きい。出勤日の予定をまとめて入力できる仕組みを」
--   という要望が出ている。
--
-- 【何を足すか】
--   ① 提出の決め方を「曜日」と「出勤予定（シフト制）」から選べるようにする
--   ② 1 か月分の出勤予定を 1 回の呼び出しで置き換える関数
--   ③ 自分の予定は本人も入れられるようにする
--
-- 【なぜ本人にも開けるか】
--   シフトを一番よく知っているのは本人である。
--   管理者だけが入力できると、人数が増えたぶんだけ管理者の作業が増え、
--   いずれ入力されなくなる。入力されなければ提出状況は意味を失う。
--   他人の予定を触れるのは従来どおり管理者だけにする。
--
-- 【入れていない日は「対象外」】
--   予定が入っていない日を未提出として赤くすると、
--   運用を始めた月は画面が真っ赤になって誰も見なくなる。
--   予定が無い日は休みとみなす。
--   （そのかわり「今月の予定を 1 日も入れていない人」を画面に出して促す）
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 決め方の選択（曜日 / 出勤予定）
-- -----------------------------------------------------------------------------

alter table public.performance_submission_settings
  add column if not exists uses_schedule boolean not null default false;

comment on column public.performance_submission_settings.uses_schedule is
  'true = 出勤予定（シフト制）で決める。曜日は見ない。false = 曜日で決める（018 の既定）。';

-- 「出勤予定で決める人」の今月の予定を引くときに使う
create index if not exists performance_submission_uses_schedule_idx
  on public.performance_submission_settings (organization_id)
  where uses_schedule;


-- -----------------------------------------------------------------------------
-- 2. 自分の予定は本人も入れられるようにする（RLS）
--
--   019 では insert / update とも admin 限定だった。
--   自分の行に限り member 以上でも触れるようにする。
--   他人の行は従来どおり admin だけ。
-- -----------------------------------------------------------------------------

drop policy if exists performance_submission_exceptions_insert
  on public.performance_submission_exceptions;
create policy performance_submission_exceptions_insert
  on public.performance_submission_exceptions
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    or (
      (select app.has_role(organization_id, 'member'))
      and member_id = (select app.current_member_id(organization_id))
    )
  );

drop policy if exists performance_submission_exceptions_update
  on public.performance_submission_exceptions;
create policy performance_submission_exceptions_update
  on public.performance_submission_exceptions
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  )
  with check ((select app.is_member(organization_id)));


-- -----------------------------------------------------------------------------
-- 3. 提出設定に「決め方」を足す
--
--   引数が増えるため、古い 4 引数の関数は落としてから作り直す。
--   残したまま既定値つきで足すと、4 引数で呼んだときにどちらを呼ぶか
--   決まらず PostgreSQL がエラーにする。
-- -----------------------------------------------------------------------------

drop function if exists public.set_submission_setting(uuid, boolean, text[], text);
drop function if exists app.set_submission_setting(uuid, boolean, text[], text);

create or replace function app.set_submission_setting(
  target_member_id    uuid,
  target_is_required  boolean,
  target_weekdays     text[],
  target_note         text,
  target_uses_schedule boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  if app.role_rank(actor_role) < app.role_rank('admin') then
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
$$;

comment on function app.set_submission_setting is
  '実績の提出設定を保存する（admin 以上）。uses_schedule = true なら曜日ではなく出勤予定で決める。';

create or replace function public.set_submission_setting(
  target_member_id uuid, target_is_required boolean,
  target_weekdays text[], target_note text,
  target_uses_schedule boolean default false
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_setting(target_member_id, target_is_required,
                                    target_weekdays, target_note, target_uses_schedule);
$$;

revoke execute on function app.set_submission_setting(uuid, boolean, text[], text, boolean)
  from public, anon;
revoke execute on function public.set_submission_setting(uuid, boolean, text[], text, boolean)
  from public, anon;
grant execute on function app.set_submission_setting(uuid, boolean, text[], text, boolean)
  to authenticated;
grant execute on function public.set_submission_setting(uuid, boolean, text[], text, boolean)
  to authenticated;


-- -----------------------------------------------------------------------------
-- 4. 1 日単位の設定を、自分の分なら本人も変えられるようにする
--
--   019 の関数は admin 限定だった。自分の分だけ member 以上に開く。
-- -----------------------------------------------------------------------------

create or replace function app.set_submission_exception(
  target_member_id uuid,
  target_work_date date,
  target_is_required boolean,
  target_note text,
  target_clear boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 他人の予定を触れるのは管理者だけ
  if actor_id <> target_member_id
     and app.role_rank(actor_role) < app.role_rank('admin') then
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
$$;

comment on function app.set_submission_exception is
  '提出対象を日単位で決める。自分の分は member 以上、他人の分は admin 以上。target_clear = true で取り消す。';


-- -----------------------------------------------------------------------------
-- 5. 1 か月分の出勤予定をまとめて置き換える
--
-- 【なぜ「置き換え」にするか】
--   画面は 1 か月のカレンダーで、押した日の集まりがそのまま予定になる。
--   「足す」だけにすると、間違えて押した日を消す手段が別に要る。
--   送られてきた日の集まりを、その月の予定そのものとして扱う。
--
-- 【曜日で決める人にも使える】
--   曜日の設定で対象になる日を外したいときは、その日に「対象外」の行を残す。
--   こうしておくと、どちらの決め方の人でも
--   「保存したあとの対象日 = 画面で選んだ日」が必ず成り立つ。
--
-- 【1 回の呼び出しで終わらせる】
--   31 日ぶんを 1 日ずつ呼ぶと、画面を 1 回保存するのに 31 往復になる。
--   月をまたいだ日付は無視する（画面の送信内容を信用しない）。
-- -----------------------------------------------------------------------------

create or replace function app.set_submission_schedule(
  target_member_id uuid,
  target_year      integer,
  target_month     integer,
  target_dates     date[],
  target_note      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if actor_id <> target_member_id
     and app.role_rank(actor_role) < app.role_rank('admin') then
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
$$;

comment on function app.set_submission_schedule is
  '1 か月分の出勤予定を置き換える。自分の分は member 以上、他人の分は admin 以上。保存後の対象日は渡した日付そのものになる。';

create or replace function public.set_submission_schedule(
  target_member_id uuid, target_year integer, target_month integer,
  target_dates date[], target_note text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_schedule(target_member_id, target_year, target_month,
                                     target_dates, target_note);
$$;

revoke execute on function app.set_submission_schedule(uuid, integer, integer, date[], text)
  from public, anon;
revoke execute on function public.set_submission_schedule(uuid, integer, integer, date[], text)
  from public, anon;
grant execute on function app.set_submission_schedule(uuid, integer, integer, date[], text)
  to authenticated;
grant execute on function public.set_submission_schedule(uuid, integer, integer, date[], text)
  to authenticated;
