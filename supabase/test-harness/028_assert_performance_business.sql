-- =============================================================================
-- 032 実績の事業: RLS・既定の事業・事業をまたがない一意・削除・期間の合計（人 × 日）
-- 025 / 026 の検証データ（A社のキャリア・現場）を使う。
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
  r jsonb;
  blocked boolean := false;
  first_business uuid;
  second_business uuid;
  carrier uuid;
  site uuid;
  day1 uuid;
  day2 uuid;
begin
  -- 事業を指定せずに足したキャリアは、その会社の最初の事業に入る
  select id into first_business from public.performance_businesses
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and deleted_at is null
   order by sort_order, created_at limit 1;
  perform pg_temp.assert(first_business is not null, 'キャリアのある会社には事業がある');
  perform pg_temp.assert(
    (select count(*) from public.performance_carriers
      where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and business_id is null) = 0,
    'すべてのキャリアが事業に属する');

  perform set_config('role', 'authenticated', true);

  -- member は事業を見られるが、作れない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  perform pg_temp.assert(
    (select count(*) from public.performance_businesses where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') >= 1,
    'member は自社の事業を見られる');
  begin
    insert into public.performance_businesses (organization_id, name)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '勝手な事業');
  exception when insufficient_privilege or check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は事業を作れない');

  -- 他社の人には見えない
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  perform pg_temp.assert(
    (select count(*) from public.performance_businesses where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0,
    '他社の事業は見えない');

  -- admin は事業を作れる（2 段目を使わない事業）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  insert into public.performance_businesses
    (organization_id, name, level1_label, level2_label, level3_label, items_visible, productivity_items, focus_item, case_items)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '保険', '保険会社', null, '商品',
            array['mnp', 'new'], array['mnp'], null, array['mnp', 'new'])
    returning id into second_business;
  perform pg_temp.assert(second_business is not null, 'admin は事業を作れる');

  blocked := false;
  begin
    insert into public.performance_businesses (organization_id, name, items_visible)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '項目なし', array[]::text[]);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '項目が 1 つも無い事業は作れない');

  blocked := false;
  begin
    insert into public.performance_businesses (organization_id, name, items_visible)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '知らない項目', array['zzz']);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '知らない項目の枠は使えない');

  -- 同じキャリア名でも、事業が違えば登録できる
  insert into public.performance_carriers (organization_id, business_id, code, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', second_business, 'docomo', 'docomo')
    returning id into carrier;
  perform pg_temp.assert(carrier is not null, '別の事業なら同じ名前の 1 段目を登録できる');

  insert into public.performance_sites (organization_id, carrier_id, name, week_start)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', carrier, '終身保険', 'mon')
    returning id into site;

  perform set_config('role', 'postgres', true);

  -- 他社の事業にキャリアを付けられない
  blocked := false;
  begin
    insert into public.performance_carriers (organization_id, business_id, code, name)
      values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', second_business, 'x', 'x');
  exception when foreign_key_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他社の事業にキャリアを付けられない');

  -- 期間の合計は「人 × 日」。2 人が同じ日に稼働したら 2
  insert into public.performance_days (organization_id, member_id, work_date, worked)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000002', '2026-07-15', true)
    returning id into day1;
  insert into public.performance_days (organization_id, member_id, work_date, worked)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003', '2026-07-15', true)
    returning id into day2;
  insert into public.performance_entries (organization_id, performance_day_id, carrier_id, site_id, mnp_count)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', day1, carrier, site, 4);

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  perform pg_temp.assert(
    (select worked_days from public.performance_range_totals(
       'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-07-15', '2026-07-15')) = 2,
    '会社全体の稼働人日は 人 × 日 で数える（同じ日の 2 人は 2）');
  perform pg_temp.assert(
    (select worked_days from public.performance_range_totals(
       'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-07-15', '2026-07-15', null, second_business)) = 1
    and (select mnp_total from public.performance_range_totals(
       'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-07-15', '2026-07-15', null, second_business)) = 4,
    '事業で絞ると、その事業の明細がある 人 × 日 と件数だけ');
  perform pg_temp.assert(
    (select worked_days from public.v_performance_monthly_by_member_business
      where business_id = second_business and year = 2026 and month = 7
        and member_id = 'a0000000-0000-4000-8000-000000000002') = 1,
    '事業ごとの月次集計に出る');

  -- 事業の削除: その事業のキャリア・現場・明細もまとめて消える
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  r := public.delete_performance_master('business', second_business);
  perform pg_temp.assert(r ->> 'reason' = 'forbidden', 'member は事業を削除できない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.delete_performance_master('business', second_business);
  perform pg_temp.assert((r ->> 'ok')::boolean and (r ->> 'deleted_entries')::integer = 1,
    'admin は事業を削除でき、その事業の明細が消える');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select deleted_at is not null from public.performance_carriers where id = carrier)
    and (select deleted_at is not null from public.performance_sites where id = site),
    '事業の下のキャリアと現場も削除される');

  -- 最後の 1 つは消せない
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.delete_performance_master('business', first_business);
  perform pg_temp.assert(r ->> 'reason' = 'last_business', '最後の 1 つの事業は削除できない');
  perform set_config('role', 'postgres', true);
end;
$$;

select '028_assert_performance_business.sql: 全アサーション合格' as result;
