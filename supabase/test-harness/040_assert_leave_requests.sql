-- =============================================================================
-- 050 希望休の申請（Vertex の 049・ADR 0035 を元本へ移した。ADR 0037）
-- 010 の検証データ（A 社: owner 111 / admin 112 / member 113 / viewer 114、B 社）を使う。最後に元に戻す。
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
  admin_a constant uuid := '11111111-1111-4111-8111-111111111112';
  member_a constant uuid := '11111111-1111-4111-8111-111111111113';
  viewer_a constant uuid := '11111111-1111-4111-8111-111111111114';
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  admin_a_id constant uuid := 'a0000000-0000-4000-8000-000000000002';
  today date := (now() at time zone 'Asia/Tokyo')::date;
  r jsonb;
  req uuid;
  seen integer;
  blocked boolean;
  role_id uuid;
begin
  perform set_config('role', 'authenticated', true);

  -- ── 会社設定で使わない会社では出せない ─────────────────────────
  perform auth.set_test_user(member_a);
  r := app.submit_leave_request(org_a, array[today + 1], '');
  perform pg_temp.assert(r->>'reason' = 'leave_disabled', '会社設定で使っていなければ申請できない');

  perform set_config('role', 'postgres', true);
  insert into public.organization_settings (organization_id, key, value)
    values (org_a, 'performance_leave_request_enabled', 'true'::jsonb)
    on conflict (organization_id, key) do update set value = excluded.value;
  perform set_config('role', 'authenticated', true);

  -- ── 本人が申請する ─────────────────────────────────────
  perform auth.set_test_user(member_a);
  r := app.submit_leave_request(org_a, array[today + 1, today + 2, today + 1], '通院');
  perform pg_temp.assert((r->>'ok')::boolean and (r->>'added')::int = 2, '日付をまとめて申請できる（同じ日は 1 件）');
  r := app.submit_leave_request(org_a, array[today + 1], '');
  perform pg_temp.assert((r->>'added')::int = 0 and jsonb_array_length(r->'skipped') = 1, '申請中の日は出し直さない');
  r := app.submit_leave_request(org_a, array[today - 1], '');
  perform pg_temp.assert(r->>'reason' = 'date_out_of_range', '今日より前は申請できない');
  r := app.submit_leave_request(org_a, '{}', '');
  perform pg_temp.assert(r->>'reason' = 'no_dates', '日付が無ければ申請できない');
  select count(*) into seen from public.performance_leave_requests where organization_id = org_a;
  perform pg_temp.assert(seen = 2, '本人には自分の希望休が見える');

  blocked := false;
  begin
    insert into public.performance_leave_requests (organization_id, member_id, leave_date, batch_id)
      values (org_a, member_a_id, today + 5, gen_random_uuid());
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '表へ直接は書けない（関数だけ）');

  -- ── 締め切り ─────────────────────────────────────────
  perform set_config('role', 'postgres', true);
  insert into public.organization_settings (organization_id, key, value)
    values (org_a, 'performance_leave_request_deadline_day', '28'::jsonb)
    on conflict (organization_id, key) do update set value = excluded.value;
  perform set_config('role', 'authenticated', true);
  r := app.submit_leave_request(org_a, array[today], '');
  perform pg_temp.assert(r->>'reason' = 'past_deadline', '今月の希望休は前月の締め切りを過ぎると出せない');
  perform set_config('role', 'postgres', true);
  delete from public.organization_settings where organization_id = org_a and key = 'performance_leave_request_deadline_day';
  perform set_config('role', 'authenticated', true);

  -- ── 見える人 ─────────────────────────────────────────
  perform auth.set_test_user(viewer_a);
  select count(*) into seen from public.performance_leave_requests where organization_id = org_a;
  perform pg_temp.assert(seen = 0, '対応する権限が無い人には、ほかの人の希望休は見えない');
  perform auth.set_test_user(admin_a);
  select count(*) into seen from public.performance_leave_requests where organization_id = org_a;
  perform pg_temp.assert(seen = 2, '対応する人（既定は管理者以上）には全員分が見える');

  -- ── 対応する ─────────────────────────────────────────
  perform auth.set_test_user(member_a);
  select id into req from public.performance_leave_requests
   where organization_id = org_a and leave_date = today + 1;
  r := app.decide_leave_request(req, true, '');
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', 'メンバーは対応できない');

  perform auth.set_test_user(admin_a);
  r := app.decide_leave_request(req, true, '');
  perform pg_temp.assert((r->>'ok')::boolean, '対応する人は承認できる');
  perform pg_temp.assert(
    exists (select 1 from public.performance_submission_exceptions
             where member_id = member_a_id and work_date = today + 1 and not is_required and deleted_at is null),
    '承認した日は、本人の提出対象から外れる');
  r := app.decide_leave_request(req, false, 'やっぱり');
  perform pg_temp.assert(r->>'reason' = 'already_decided', '対応済みはもう一度対応できない');

  select id into req from public.performance_leave_requests
   where organization_id = org_a and leave_date = today + 2;
  r := app.decide_leave_request(req, false, '');
  perform pg_temp.assert(r->>'reason' = 'note_required', '却下は理由が要る');
  r := app.decide_leave_request(req, false, '人数が足りないため');
  perform pg_temp.assert((r->>'ok')::boolean, '理由を付けて却下できる');
  perform pg_temp.assert(
    not exists (select 1 from public.performance_submission_exceptions
                 where member_id = member_a_id and work_date = today + 2 and deleted_at is null),
    '却下した日は提出対象のまま');

  perform auth.set_test_user(member_a);
  r := app.submit_leave_request(org_a, array[today + 2], '再申請');
  perform pg_temp.assert((r->>'added')::int = 1, '却下された日は出し直せる');

  -- ── 自分の分 ─────────────────────────────────────────
  perform auth.set_test_user(admin_a);
  r := app.submit_leave_request(org_a, array[today + 3], '');
  select id into req from public.performance_leave_requests where member_id = admin_a_id and leave_date = today + 3;
  r := app.decide_leave_request(req, true, '');
  perform pg_temp.assert(r->>'reason' = 'self_decision', '自分の希望休は自分で決められない');
  perform auth.set_test_user(owner_a);
  r := app.decide_leave_request(req, true, '');
  perform pg_temp.assert((r->>'ok')::boolean, 'オーナーはほかの人の希望休を承認できる');

  -- ── 役職で付ける ───────────────────────────────────────
  insert into public.organization_roles (organization_id, name, capabilities)
    values (org_a, '検証: 管理職', array['performance.create', 'performance.leave']) returning id into role_id;
  update public.organization_members set custom_role_id = role_id where id = member_a_id;
  perform auth.set_test_user(admin_a);
  r := app.submit_leave_request(org_a, array[today + 4], '');
  select id into req from public.performance_leave_requests where member_id = admin_a_id and leave_date = today + 4;
  perform auth.set_test_user(member_a);
  select count(*) into seen from public.performance_leave_requests where organization_id = org_a;
  perform pg_temp.assert(seen >= 4, '「希望休に対応する」の役職の人には全員分が見える');
  r := app.decide_leave_request(req, true, '');
  perform pg_temp.assert((r->>'ok')::boolean, '役職で「希望休に対応する」を付けた人は承認できる');

  -- ── 後片付け ────────────────────────────────────────
  perform set_config('role', 'postgres', true);
  update public.organization_members set custom_role_id = null where id = member_a_id;
  delete from public.organization_roles where id = role_id;
  delete from public.performance_submission_exceptions where note = '希望休（承認）';
  delete from public.performance_leave_requests where organization_id = org_a;
  delete from public.organization_settings where organization_id = org_a and key = 'performance_leave_request_enabled';
end;
$$;

\echo ' 希望休の申請（049）に合格しました'
