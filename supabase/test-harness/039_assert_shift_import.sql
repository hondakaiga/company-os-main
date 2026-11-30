-- =============================================================================
-- 049 シフト表の取り込み（ADR 0035）
-- 010 の検証データ（A 社: owner 111 / member 113、B 社: owner 221）に、検証用のメンバーを足して使う。最後に消す。
--
-- 【ここで確かめること】
--   - 渡した人の 1 か月ぶんが、渡した日だけに置き換わる（出勤予定の画面と同じ決まり）
--   - 曜日で決める人は、曜日では対象になる休みの日に「対象外」が残る
--   - 渡さなかった人の予定には触らない
--   - 1 人でも不正なら何も書かない（他社の人・停止中の人・同じ人が 2 回・月の外の日・ない日付）
--   - できるのは「シフトを取り込む」の人とオーナー。「提出設定・全員の出勤予定を決める」の人にも付く
--   - 「シフトを取り込む」だけでは、ほかの人の出勤予定を 1 人ずつ直すことはできない
--   - 表の読み方の指定は、取り込める人だけが会社ごとに保存できる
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
  member_b_id constant uuid := 'b0000000-0000-4000-8000-000000000002';
  -- 検証用のメンバー（ログインしない人）
  weekly constant uuid := 'a0000000-0000-4000-8000-0000000000e1';   -- 曜日で決める（月〜金）
  shifty constant uuid := 'a0000000-0000-4000-8000-0000000000e2';   -- 出勤予定で決める
  other  constant uuid := 'a0000000-0000-4000-8000-0000000000e3';   -- 取り込みに入れない人
  gone   constant uuid := 'a0000000-0000-4000-8000-0000000000e4';   -- 停止中
  r jsonb;
  cnt integer;
  role_id uuid;
begin
  insert into public.organization_members (id, organization_id, invited_email, display_name, role, is_active) values
    (weekly, org_a, 'shift-weekly@a.example.com', '検証 曜日', 'member', true),
    (shifty, org_a, 'shift-shifty@a.example.com', '検証 シフト', 'member', true),
    (other,  org_a, 'shift-other@a.example.com',  '検証 ほか', 'member', true),
    (gone,   org_a, 'shift-gone@a.example.com',   '検証 停止', 'member', false);
  insert into public.performance_submission_settings (organization_id, member_id, is_required, weekdays, uses_schedule) values
    (org_a, weekly, true, array['mon','tue','wed','thu','fri'], false),
    (org_a, shifty, true, array['mon','tue','wed','thu','fri','sat','sun'], true),
    (org_a, other,  true, array['mon','tue','wed','thu','fri','sat','sun'], true);
  -- 前から入っている予定（置き換わること・触らないことを確かめる）
  insert into public.performance_submission_exceptions (organization_id, member_id, work_date, is_required, note) values
    (org_a, shifty, '2027-02-10', true, '前の予定'),
    (org_a, other,  '2027-02-10', true, '取り込みに入れない人の予定');

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_a);

  -- 2027-02-01 は月曜
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', weekly, 'dates', jsonb_build_array('2027-02-01', '2027-02-02', '2027-02-06')),
    jsonb_build_object('member_id', shifty, 'dates', jsonb_build_array('2027-02-03', '2027-02-03'))
  ));
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and (r->>'members')::int = 2 and (r->>'required_days')::int = 4,
    'オーナーは 2 人ぶんをまとめて取り込める（同じ日が 2 回あっても 1 日）');

  select count(*) into cnt from public.performance_submission_exceptions
   where member_id = weekly and deleted_at is null and is_required and work_date between '2027-02-01' and '2027-02-28';
  perform pg_temp.assert(cnt = 3, '曜日で決める人: 表で出勤の日だけが対象になる（土曜も含む）');
  select count(*) into cnt from public.performance_submission_exceptions
   where member_id = weekly and deleted_at is null and not is_required and work_date between '2027-02-01' and '2027-02-28';
  perform pg_temp.assert(cnt = 18, '曜日で決める人: 曜日では対象になる休みの日（平日 20 日 − 2 日）に「対象外」が残る');

  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = shifty and deleted_at is null and work_date between '2027-02-01' and '2027-02-28') = 1
    and exists (select 1 from public.performance_submission_exceptions
      where member_id = shifty and deleted_at is null and work_date = '2027-02-03' and is_required and note is null),
    '出勤予定で決める人: 表の日だけになり、前の予定（2/10）は取り消される');

  perform pg_temp.assert(
    exists (select 1 from public.performance_submission_exceptions
      where member_id = other and deleted_at is null and work_date = '2027-02-10' and is_required),
    '取り込みに入れなかった人の予定は残る');

  -- 空の日の集まり = その月は全部休み
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', '[]'::jsonb)));
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and not exists (
    select 1 from public.performance_submission_exceptions
     where member_id = shifty and deleted_at is null and work_date between '2027-02-01' and '2027-02-28'),
    '出勤日のない人は、その月が全部休みになる');

  -- 1 人でも不正なら何も書かない
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', jsonb_build_array('2027-02-20')),
    jsonb_build_object('member_id', member_b_id, 'dates', jsonb_build_array('2027-02-21'))));
  perform pg_temp.assert(r->>'reason' = 'member_not_found', '他社の人は取り込めない');
  perform pg_temp.assert(not exists (select 1 from public.performance_submission_exceptions
     where member_id = shifty and deleted_at is null and work_date = '2027-02-20'),
    '1 人でも不正なら、ほかの人の分も書かない');

  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', gone, 'dates', jsonb_build_array('2027-02-20'))));
  perform pg_temp.assert(r->>'reason' = 'member_not_found', '停止中の人は取り込めない');

  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', '[]'::jsonb),
    jsonb_build_object('member_id', shifty, 'dates', '[]'::jsonb)));
  perform pg_temp.assert(r->>'reason' = 'duplicate_member', '同じ人が 2 回あれば断る');

  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', jsonb_build_array('2027-03-01'))));
  perform pg_temp.assert(r->>'reason' = 'date_out_of_month', '月の外の日は断る（黙って捨てない）');

  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', jsonb_build_array('2027-02-30'))));
  perform pg_temp.assert(r->>'reason' = 'date_invalid', 'ない日付は断る');

  r := app.import_shift_schedules(org_a, 2027, 2, '[]'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'entries_invalid', '空の取り込みは断る');
  r := app.import_shift_schedules(org_a, 2027, 13, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', '[]'::jsonb)));
  perform pg_temp.assert(r->>'reason' = 'invalid_month', '13 月は断る');

  -- 表の読み方の指定
  r := app.save_shift_import_preset(org_a, '{"orientation":"people_rows","symbols":{"○":"work"},"names":{}}'::jsonb);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and exists (
    select 1 from public.organization_settings where organization_id = org_a and key = 'performance_shift_import_preset'),
    'オーナーは表の読み方の指定を保存できる');
  r := app.save_shift_import_preset(org_a, '"文字"'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'preset_invalid', '指定はオブジェクトだけ');

  -- 権限
  perform auth.set_test_user(member_a);
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', member_a_id, 'dates', jsonb_build_array('2027-02-05'))));
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', 'メンバーは取り込めない（自分の分でも）');
  r := app.save_shift_import_preset(org_a, '{}'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', 'メンバーは指定を保存できない');

  perform auth.set_test_user(owner_b);
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', '[]'::jsonb)));
  perform pg_temp.assert(r->>'reason' = 'not_a_member', '他社のオーナーは取り込めない');
  r := app.save_shift_import_preset(org_a, '{}'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'not_a_member', '他社のオーナーは指定を保存できない');

  -- 役職で付ける
  perform auth.set_test_user(owner_a);
  insert into public.organization_roles (organization_id, name, capabilities)
    values (org_a, '検証: シフト係', array['performance.create', 'performance.shift']) returning id into role_id;
  update public.organization_members set custom_role_id = role_id where id = member_a_id;
  perform auth.set_test_user(member_a);
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', jsonb_build_array('2027-02-11'))));
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), '「シフトを取り込む」を付けた役職の人は取り込める');
  r := app.save_shift_import_preset(org_a, '{"orientation":null,"symbols":{},"names":{}}'::jsonb);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), '「シフトを取り込む」の人は指定を保存できる');
  r := app.set_submission_schedule(shifty, 2027, 2, array['2027-02-12']::date[], null);
  perform pg_temp.assert(r->>'reason' = 'not_own_record',
    '「シフトを取り込む」だけでは、ほかの人の出勤予定を 1 人ずつ直せない（提出設定は別の項目）');

  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['performance.create', 'performance.submission'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'performance.shift'),
    '「提出設定・全員の出勤予定を決める」の人には「シフトを取り込む」も付く');
  r := app.import_shift_schedules(org_a, 2027, 2, jsonb_build_array(
    jsonb_build_object('member_id', shifty, 'dates', jsonb_build_array('2027-02-12'))));
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), '提出設定の人も取り込める');

  -- 表へ直接は書けない（会社設定もメンバーには書けない）
  perform pg_temp.assert(
    not has_function_privilege('anon', 'public.import_shift_schedules(uuid, integer, integer, jsonb)', 'execute'),
    'ログインしていない人は取り込みの関数を呼べない');

  -- 後片付け
  perform set_config('role', 'postgres', true);
  update public.organization_members set custom_role_id = null where id = member_a_id;
  delete from public.organization_roles where id = role_id;
  delete from public.organization_settings where organization_id = org_a and key = 'performance_shift_import_preset';
  delete from public.performance_submission_exceptions where member_id in (weekly, shifty, other, gone);
  delete from public.performance_submission_settings where member_id in (weekly, shifty, other, gone);
  delete from public.organization_members where id in (weekly, shifty, other, gone);
end;
$$;

\echo ' シフト表の取り込み（049）に合格しました'
