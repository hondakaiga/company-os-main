-- =============================================================================
-- 052・053 店舗の実績（店舗の日報。ADR 0039・0041）
-- 010 の検証データ（A 社: owner 111 / member 113 / viewer 114、B 社: owner 221）を使う。最後に元に戻す。
--
-- 【ここで確かめること】
--   - 会社設定で使う会社だけ。まだ入っていない日は、実績を登録できる人なら誰でも入れられる（自分の店舗でなくても）
--   - 入力済みの日の上書きと過去の日は「店舗の実績を直す」の人だけ。上書きした前の数字は監査ログに残る（053）
--   - うちブース（MNP・新規）は全体を超えられない（053）
--   - 店舗のキャリアで使わない項目・範囲外・未来の日は弾く
--   - 見えるのは「店舗の実績を見る」の人だけ。他社からは見えない・入れられない（053）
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
  org_a constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  owner_a constant uuid := '11111111-1111-4111-8111-111111111111';
  member_a constant uuid := '11111111-1111-4111-8111-111111111113';
  viewer_a constant uuid := '11111111-1111-4111-8111-111111111114';
  owner_b constant uuid := '22222222-2222-4222-8222-222222222221';
  carrier constant uuid := 'a4000000-0000-4000-8000-0000000000f3';
  site constant uuid := 'a5000000-0000-4000-8000-0000000000f3';
  today date := (now() at time zone 'Asia/Tokyo')::date;
  r jsonb;
  seen integer;
begin
  insert into public.performance_carriers (id, organization_id, code, name, sort_order, uses_mnp, uses_new, uses_up, uses_extra1)
    values (carrier, org_a, 'test053', '検証キャリア', 99, true, true, false, true);
  insert into public.performance_sites (id, organization_id, carrier_id, name)
    values (site, org_a, carrier, '検証の店舗');
  perform set_config('role', 'authenticated', true);

  -- ── 会社設定がオフなら入れられない ─────────────────────
  perform auth.set_test_user(member_a);
  r := app.save_site_report(site, today, '{"mnp": 3}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'disabled', '会社設定がオフなら入れられない');

  perform set_config('role', 'postgres', true);
  insert into public.organization_settings (organization_id, key, value)
    values (org_a, 'performance_store_reports_enabled', 'true'::jsonb)
    on conflict (organization_id, key) do update set value = excluded.value;
  perform set_config('role', 'authenticated', true);

  -- ── 誰でも入れられる・上書き ─────────────────────────────
  perform auth.set_test_user(member_a);
  r := app.save_site_report(site, today, '{"mnp": 3, "new": 2, "extra1": 1}'::jsonb, ' 雨で来店少なめ ');
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and not (r->>'overwritten')::boolean, '一般の人も、まだ入っていない日の店舗の実績を入れられる');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(exists (
      select 1 from public.performance_site_reports
       where site_id = site and work_date = today and mnp_count = 3 and new_count = 2 and extra1_count = 1
         and up_count = 0 and note = '雨で来店少なめ' and carrier_id = carrier),
    '入れた数字とメモが入る（無い項目は 0、メモは前後の空白を落とす）');
  perform set_config('role', 'authenticated', true);

  r := app.save_site_report(site, today, '{"mnp": 9}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'already_entered', '一般の人は、入力済みの日を直せない（053）');

  perform auth.set_test_user(owner_a);
  r := app.save_site_report(site, today, '{"mnp": 5, "new": 0, "mnp_booth": 2}'::jsonb, '');
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and (r->>'overwritten')::boolean, '直す権限のある人は上書きできる');
  select count(*) into seen from public.performance_site_reports where site_id = site and work_date = today;
  perform pg_temp.assert(seen = 1, '1 店舗 1 日は 1 行のまま');
  perform pg_temp.assert(exists (
      select 1 from public.performance_site_reports
       where site_id = site and work_date = today and mnp_count = 5 and new_count = 0 and extra1_count = 0 and note is null
         and mnp_booth_count = 2 and new_booth_count = 0),
    'あとから入れた数字が正になる（うちブースも入る）');
  r := app.save_site_report(site, today, '{"mnp": 5, "mnp_booth": 6}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'booth_over_total' and r->>'item' = 'mnp_booth', 'うちブースは全体を超えられない');
  r := app.save_site_report(site, today, '{"new": 1, "new_booth": -1}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'count_out_of_range', 'うちブースもマイナスは入れられない');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(exists (
      select 1 from public.audit_logs
       where action = 'performance.site_report_updated' and target_id = site::text
         and (before #>> '{counts,mnp}')::int = 3 and (after #>> '{counts,mnp}')::int = 5),
    '上書きした前の数字は監査ログに残る');
  perform set_config('role', 'authenticated', true);

  -- ── 弾くもの ───────────────────────────────────────────
  perform auth.set_test_user(member_a);
  r := app.save_site_report(site, today, '{"up": 1}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'item_not_used' and r->>'item' = 'up', '店舗のキャリアで使わない項目は入れられない');
  r := app.save_site_report(site, today, '{"mnp": -1}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'count_out_of_range', 'マイナスは入れられない');
  r := app.save_site_report(site, today, '{"mnp": 100000}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'count_out_of_range', '上限（99999）を超えると入れられない');
  r := app.save_site_report(site, today, '{"mnp": "三"}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'counts_invalid', '数でないものは入れられない');
  r := app.save_site_report(site, today, '[1]'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'counts_invalid', '項目はオブジェクトで渡す');
  r := app.save_site_report(site, today + 1, '{"mnp": 1}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'future_date', '未来の日は入れられない');
  r := app.save_site_report(site, today - 30, '{"mnp": 1}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'window_closed', '一般の人は、入れられる日数を過ぎた日は入れられない');
  r := app.save_site_report(site, today, '{"mnp": 1}'::jsonb, repeat('あ', 501));
  perform pg_temp.assert(r->>'reason' = 'note_too_long', 'メモは 500 文字まで');

  perform auth.set_test_user(owner_a);
  r := app.save_site_report(site, today - 30, '{"mnp": 1}'::jsonb, null);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), '直す権限のある人は過去の日も入れられる（12 月 1 日からの手入力など）');

  perform auth.set_test_user(viewer_a);
  if not app.has_capability(org_a, 'performance.create') then
    r := app.save_site_report(site, today, '{"mnp": 1}'::jsonb, null);
    perform pg_temp.assert(r->>'reason' = 'insufficient_role', '実績を登録できない人は入れられない');
  end if;

  -- ── 見える範囲（053）─────────────────────────────────────
  perform auth.set_test_user(member_a);
  select count(*) into seen from public.performance_site_reports where site_id = site;
  perform pg_temp.assert(seen = 0, '「店舗の実績を見る」が無い人には見えない');
  perform pg_temp.assert(not app.has_capability(org_a, 'performance.store_view') and not app.has_capability(org_a, 'performance.store_edit'),
    '一般の人の既定は、見る・直すとも無し');

  perform auth.set_test_user(owner_a);
  select count(*) into seen from public.performance_site_reports where site_id = site;
  perform pg_temp.assert(seen = 2, '見る権限のある人は見られる');
  perform pg_temp.assert(app.role_grants(array['performance.store_edit'], 'performance.store_view'),
    '直す人には見るも付く');

  perform auth.set_test_user(owner_b);
  select count(*) into seen from public.performance_site_reports where site_id = site;
  perform pg_temp.assert(seen = 0, '他社からは見えない');
  r := app.save_site_report(site, today, '{"mnp": 9}'::jsonb, null);
  perform pg_temp.assert(r->>'reason' = 'site_not_found', '他社の店舗には入れられない');

  begin
    insert into public.performance_site_reports (organization_id, site_id, carrier_id, work_date)
      values (org_a, site, carrier, today - 1);
    perform pg_temp.assert(false, '表に直接は書けない');
  exception when insufficient_privilege then
    perform pg_temp.assert(true, '表に直接は書けない（関数だけ）');
  end;

  perform pg_temp.assert(
    not has_function_privilege('anon', 'public.save_site_report(uuid, date, jsonb, text)', 'execute'),
    'ログインしていない人は関数を呼べない');

  -- 後片付け
  perform set_config('role', 'postgres', true);
  delete from public.performance_site_reports where site_id = site;
  delete from public.organization_settings where organization_id = org_a and key = 'performance_store_reports_enabled';
  delete from public.performance_sites where id = site;
  delete from public.performance_carriers where id = carrier;
end;
$$;

\echo ' 店舗の実績（052・053）に合格しました'
