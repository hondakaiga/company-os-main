-- =============================================================================
-- 051 シフト表とスプレッドシートの連携（ADR 0038）
-- 010 の検証データ（A 社: owner 111 / member 113、B 社: owner 221）を使う。最後に元に戻す。
--
-- 【ここで確かめること】
--   - 承認した希望休の日は、シフト表で出勤になっていても取り込み直しで休みのまま残る（leave_kept）
--   - スプレッドシートへの書き込みの結果は「希望休に対応する」の人だけが、承認済みの申請にだけ残せる
--   - シフト表のスプレッドシートの指定は「シフトを取り込む」の人だけが保存できる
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
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  owner_b constant uuid := '22222222-2222-4222-8222-222222222221';
  leave_day date := (now() at time zone 'Asia/Tokyo')::date + 40;
  work_day date;
  y integer;
  m integer;
  r jsonb;
  req uuid;
  pending_req uuid;
begin
  y := extract(year from leave_day)::integer;
  m := extract(month from leave_day)::integer;
  -- 同じ月の、希望休ではない日（出勤のまま入ることを確かめる）
  work_day := case when extract(day from leave_day) = 1 then leave_day + 1 else leave_day - 1 end;

  insert into public.organization_settings (organization_id, key, value)
    values (org_a, 'performance_leave_request_enabled', 'true'::jsonb)
    on conflict (organization_id, key) do update set value = excluded.value;
  delete from public.organization_settings where organization_id = org_a and key = 'performance_leave_request_deadline_day';
  insert into public.performance_submission_settings (organization_id, member_id, is_required, weekdays, uses_schedule)
    values (org_a, member_a_id, true, array['mon','tue','wed','thu','fri','sat','sun'], true)
    on conflict do nothing;

  perform set_config('role', 'authenticated', true);

  -- ── 本人が申請し、オーナーが承認する ───────────────────────
  perform auth.set_test_user(member_a);
  r := app.submit_leave_request(org_a, array[leave_day, leave_day + 1], '');
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), '希望休を申請できる');

  perform auth.set_test_user(owner_a);
  select id into req from public.performance_leave_requests
   where organization_id = org_a and member_id = member_a_id and leave_date = leave_day;
  select id into pending_req from public.performance_leave_requests
   where organization_id = org_a and member_id = member_a_id and leave_date = leave_day + 1;
  r := app.decide_leave_request(req, true, null);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), 'オーナーは承認できる');

  -- ── 取り込み直しても、承認した希望休は休みのまま ──────────────
  r := app.import_shift_schedules(org_a, y, m, jsonb_build_array(
    jsonb_build_object('member_id', member_a_id, 'dates', jsonb_build_array(leave_day::text, work_day::text))));
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and (r->>'leave_kept')::int = 1 and (r->>'required_days')::int = 1,
    '表で出勤でも、承認した希望休の日は出勤日に数えない（leave_kept = 1）');
  perform pg_temp.assert(exists (
      select 1 from public.performance_submission_exceptions
       where member_id = member_a_id and work_date = leave_day and deleted_at is null
         and not is_required and note = '希望休（承認）'),
    '承認した希望休の日は「希望休（承認）」の対象外として残る');
  perform pg_temp.assert(exists (
      select 1 from public.performance_submission_exceptions
       where member_id = member_a_id and work_date = work_day and deleted_at is null and is_required),
    'ほかの日は表のとおり出勤になる');

  r := app.import_shift_schedules(org_a, y, m, jsonb_build_array(
    jsonb_build_object('member_id', member_a_id, 'dates', '[]'::jsonb)));
  perform pg_temp.assert(exists (
      select 1 from public.performance_submission_exceptions
       where member_id = member_a_id and work_date = leave_day and deleted_at is null and note = '希望休（承認）'),
    '表で休みでも、希望休のメモは消えない');

  -- ── スプレッドシートへの書き込みの結果 ─────────────────────────
  r := app.record_leave_sheet_result(req, 'conflict', 'その日は「早」が入っています');
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and exists (
      select 1 from public.performance_leave_requests where id = req and sheet_status = 'conflict'
         and sheet_note is not null and sheet_checked_at is not null),
    '対応する人は書き込みの結果を残せる');
  r := app.record_leave_sheet_result(req, 'written', null);
  perform pg_temp.assert(exists (select 1 from public.performance_leave_requests where id = req and sheet_status = 'written' and sheet_note is null),
    '結果は書き直せる');
  r := app.record_leave_sheet_result(req, 'done', null);
  perform pg_temp.assert(r->>'reason' = 'status_invalid', '決まった結果だけを残せる');
  r := app.record_leave_sheet_result(pending_req, 'written', null);
  perform pg_temp.assert(r->>'reason' = 'not_approved', '未対応の申請には残せない');

  perform auth.set_test_user(member_a);
  r := app.record_leave_sheet_result(req, 'failed', null);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', '「希望休に対応する」が無い人は残せない');

  perform auth.set_test_user(owner_b);
  r := app.record_leave_sheet_result(req, 'failed', null);
  perform pg_temp.assert(r->>'reason' = 'request_not_found', '他社の人には申請が無いのと同じ');

  -- ── シフト表のスプレッドシートの指定 ─────────────────────────
  perform auth.set_test_user(owner_a);
  r := app.save_shift_sheet_source(org_a, '{"spreadsheet_id":"abcdefghijk","sheet_name":"{month}月","leave_symbol":"休"}'::jsonb);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and exists (
      select 1 from public.organization_settings where organization_id = org_a and key = 'performance_shift_sheet'),
    'オーナーはシフト表のスプレッドシートを保存できる');
  r := app.save_shift_sheet_source(org_a, '"文字"'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'source_invalid', '指定はオブジェクトだけ');
  r := app.save_shift_sheet_source(org_a, 'null'::jsonb);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), 'null で連携をやめられる');

  perform auth.set_test_user(member_a);
  r := app.save_shift_sheet_source(org_a, '{"spreadsheet_id":"zzzzzzzzzzzz"}'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', '「シフトを取り込む」が無い人は保存できない');
  perform auth.set_test_user(owner_b);
  r := app.save_shift_sheet_source(org_a, '{"spreadsheet_id":"zzzzzzzzzzzz"}'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'not_a_member', '他社の人は保存できない');

  perform pg_temp.assert(
    not has_function_privilege('anon', 'public.record_leave_sheet_result(uuid, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.save_shift_sheet_source(uuid, jsonb)', 'execute'),
    'ログインしていない人は関数を呼べない');

  -- 後片付け
  perform set_config('role', 'postgres', true);
  delete from public.performance_leave_requests where organization_id = org_a and member_id = member_a_id;
  delete from public.performance_submission_exceptions where member_id = member_a_id;
  delete from public.performance_submission_settings where member_id = member_a_id;
  delete from public.organization_settings where organization_id = org_a
     and key in ('performance_shift_sheet', 'performance_leave_request_enabled');
end;
$$;

\echo ' シフト表とスプレッドシートの連携（051）に合格しました'
