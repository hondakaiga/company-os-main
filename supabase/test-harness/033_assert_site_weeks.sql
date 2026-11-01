-- =============================================================================
-- 042 現場ごとの週の区切り（performance_site_weeks）
-- 025_assert_performance.sql の検証データ（A社の現場A）を使う。
-- =============================================================================

\set ON_ERROR_STOP on

create or replace function pg_temp.assert(condition boolean, message text)
returns void
language plpgsql
as $$
begin
  if condition is distinct from true then
    raise exception 'ASSERTION FAILED: %', message;
  end if;
  raise notice 'ok  %', message;
end;
$$;

set role postgres;

do $$
declare
  blocked boolean;
  seen integer;
begin
  perform set_config('role', 'authenticated', true);

  -- admin は自社の現場の週の区切りを作れ、直せる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  insert into public.performance_site_weeks (organization_id, site_id, week_of, start_date)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a5000000-0000-4000-8000-000000000001', '2026-11-09', '2026-11-11');
  update public.performance_site_weeks set start_date = '2026-11-10'
   where site_id = 'a5000000-0000-4000-8000-000000000001' and week_of = '2026-11-09';
  perform pg_temp.assert(
    (select start_date = '2026-11-10' from public.performance_site_weeks
      where site_id = 'a5000000-0000-4000-8000-000000000001' and week_of = '2026-11-09'),
    'admin は週の区切りを作って直せる');

  -- 前後 6 日を超えて動かせない
  blocked := false;
  begin
    update public.performance_site_weeks set start_date = '2026-11-20'
     where site_id = 'a5000000-0000-4000-8000-000000000001' and week_of = '2026-11-09';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '実際の初日は基本の初日から前後 6 日まで');

  -- member は読めるが、作れない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  select count(*) into seen from public.performance_site_weeks;
  perform pg_temp.assert(seen = 1, 'member は自社の週の区切りを読める');
  blocked := false;
  begin
    insert into public.performance_site_weeks (organization_id, site_id, week_of, start_date)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a5000000-0000-4000-8000-000000000001', '2026-11-16', '2026-11-17');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は週の区切りを作れない');

  -- 他社のオーナーは見えず、A 社の現場の週も作れない
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  select count(*) into seen from public.performance_site_weeks;
  perform pg_temp.assert(seen = 0, '他社からは週の区切りが見えない');
  blocked := false;
  begin
    insert into public.performance_site_weeks (organization_id, site_id, week_of, start_date)
      values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'a5000000-0000-4000-8000-000000000001', '2026-11-16', '2026-11-17');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他社の現場の週の区切りは、自社の名前でも作れない');

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ' 現場ごとの週の区切り（042）に合格しました'
