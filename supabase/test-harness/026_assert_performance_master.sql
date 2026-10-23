-- =============================================================================
-- 029 実績のマスタ: キャリア＋会社名の組み合わせ・削除・週のはじまり
-- 025_assert_performance.sql の検証データ（A社: docomo / KDDI、現場A・現場B）を使う。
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

-- 削除で消える実績（KDDI の現場B）と、残る実績（docomo の現場A）
insert into public.performance_days (id, organization_id, member_id, work_date, worked) values
  ('a6000000-0000-4000-8000-000000000901', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a0000000-0000-4000-8000-000000000003', '2026-09-01', true);
insert into public.performance_entries (organization_id, performance_day_id, carrier_id, site_id, mnp_count) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a6000000-0000-4000-8000-000000000901',
   'a4000000-0000-4000-8000-000000000002', 'a5000000-0000-4000-8000-000000000003', 3),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a6000000-0000-4000-8000-000000000901',
   'a4000000-0000-4000-8000-000000000001', 'a5000000-0000-4000-8000-000000000001', 2);

do $$
declare
  r jsonb;
  blocked boolean := false;
begin
  -- 同じキャリアでも会社名が違えば登録できる。全部同じなら断る
  insert into public.performance_carriers (organization_id, code, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'docomo', '株式会社サンプル');
  perform pg_temp.assert(true, '同じキャリアでも会社名が違えば登録できる');
  begin
    insert into public.performance_carriers (organization_id, code, name)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'docomo', '株式会社サンプル');
  exception when unique_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'キャリアと会社名が両方同じなら登録できない');

  -- 週のはじまりは曜日だけ
  blocked := false;
  begin
    update public.performance_sites set week_start = 'xyz'
     where id = 'a5000000-0000-4000-8000-000000000001';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '週のはじまりに曜日以外は入らない');
  update public.performance_sites set week_start = 'wed'
   where id = 'a5000000-0000-4000-8000-000000000001';

  perform set_config('role', 'authenticated', true);

  -- member は削除できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  r := public.delete_performance_master('site', 'a5000000-0000-4000-8000-000000000003');
  perform pg_temp.assert(r ->> 'reason' = 'forbidden', 'member は現場を削除できない');

  -- 他社の admin は削除できない（見つからない扱い）
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  r := public.delete_performance_master('site', 'a5000000-0000-4000-8000-000000000003');
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, true) = false, '他社のオーナーは削除できない');

  -- admin は削除でき、その現場の実績の明細も消える
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.delete_performance_master('site', 'a5000000-0000-4000-8000-000000000003');
  perform pg_temp.assert((r ->> 'ok')::boolean and (r ->> 'deleted_entries')::integer >= 1,
    'admin は現場を削除でき、その現場の明細が消える');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select deleted_at is not null and is_active = false from public.performance_sites
      where id = 'a5000000-0000-4000-8000-000000000003'),
    '削除した現場は論理削除になる');
  perform pg_temp.assert(
    (select count(*) from public.performance_entries
      where performance_day_id = 'a6000000-0000-4000-8000-000000000901') = 1,
    'ほかの現場の明細は残る');

  -- キャリア（会社名の行）の削除は、その下の現場と明細をまとめて消す
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.delete_performance_master('carrier', 'a4000000-0000-4000-8000-000000000001');
  perform pg_temp.assert((r ->> 'ok')::boolean and (r ->> 'deleted_entries')::integer >= 1,
    'キャリアを削除すると、その明細が消える');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select count(*) from public.performance_sites
      where carrier_id = 'a4000000-0000-4000-8000-000000000001' and deleted_at is null) = 0,
    'キャリアの下の現場も削除される');

  -- 削除したあとは、同じキャリア＋会社名を登録し直せる
  insert into public.performance_carriers (organization_id, code, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'docomo', 'docomo');
  perform pg_temp.assert(true, '削除したキャリア＋会社名は登録し直せる');

  -- 030: キャリアは日本語でも登録でき、追加の枠だけを使うキャリアも作れる
  insert into public.performance_carriers
    (organization_id, code, name, uses_mnp, uses_new, uses_up, uses_extra1)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'ドコモ', '見本商事', false, false, false, true);
  perform pg_temp.assert(true, '日本語のキャリアと、追加の枠だけを使うキャリアを登録できる');

  blocked := false;
  begin
    insert into public.performance_carriers
      (organization_id, code, name, uses_mnp, uses_new, uses_up)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'x', 'y', false, false, false);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '項目を 1 つも使わないキャリアは登録できない');

  perform pg_temp.assert(
    (select count(*) from information_schema.columns
      where table_name = 'v_performance_monthly_breakdown' and column_name = 'extra4_total') = 1,
    '集計のビューに追加の枠の合計がある');
end;
$$;

\echo ''
\echo '================================================'
\echo ' 実績のマスタ（029）に合格しました'
\echo '================================================'
