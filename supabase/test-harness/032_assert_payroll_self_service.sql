-- =============================================================================
-- 041 明細の行の種類・本人の年末調整の申告・源泉徴収票の交付・振込先
--   - 行の種類は支給・控除ごとに決まった値だけ。save_payslip が保存し、訂正版に写る
--   - 本人の申告: 本人だけが作れ、本人と admin 以上だけが読める。取り込まれた後は本人は同意しか変えられない。
--     管理者は取り込み・差し戻しだけ（申告の中身と同意は変えない）
--   - 交付: admin 以上だけが作れる。本人は自分の分だけ読める。交付の記録は書き換えられない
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
  org constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  member_a constant uuid := 'a0000000-0000-4000-8000-000000000003';
  viewer_a constant uuid := 'a0000000-0000-4000-8000-000000000004';
  blocked boolean;
  seen integer;
  r jsonb;
  slip uuid;
  fix uuid;
  sub uuid;
  file_ uuid;
  delivery uuid;
begin
  -- ── 1. 行の種類 ────────────────────────────────────────────
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');

  r := public.save_payslip(null, member_a, 'salary', 2026, 9, '2026-10-25', null, jsonb_build_array(
         jsonb_build_object('section','earning','name','基本給','amount',300000,'taxable',true,'category','pay'),
         jsonb_build_object('section','earning','name','交通費','amount',10000,'taxable',false,'category','commute'),
         jsonb_build_object('section','deduction','name','協会けんぽ','amount',15000,'category','social'),
         jsonb_build_object('section','deduction','name','社宅費','amount',20000)));
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '行の種類つきで明細を保存できる（041）');
  slip := (r ->> 'payslip_id')::uuid;

  -- 給与明細はオーナーだけ（045）。admin は作れず、ほかの人の明細も見えない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.save_payslip(null, member_a, 'salary', 2026, 8, null, null, jsonb_build_array(
         jsonb_build_object('section','earning','name','基本給','amount',300000,'taxable',true,'category','pay')));
  perform pg_temp.assert(not coalesce((r ->> 'ok')::boolean, false), 'admin は給与明細を作れない（045）');
  select count(*) into seen from public.payslips;
  perform pg_temp.assert(seen = 0, 'admin にはほかの人の給与明細が見えない（045）');
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  perform pg_temp.assert(
    (select category from public.payslip_items where payslip_id = slip and name = '協会けんぽ') = 'social'
    and (select category from public.payslip_items where payslip_id = slip and name = '交通費') = 'commute'
    and (select category from public.payslip_items where payslip_id = slip and name = '社宅費') is null,
    '行の種類が保存される（入っていない行は null。名前から推し量る）');

  r := public.save_payslip(slip, member_a, 'salary', 2026, 9, '2026-10-25', null, jsonb_build_array(
         jsonb_build_object('section','earning','name','基本給','amount',300000,'category','social')));
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_item', '支給の行に控除の種類は入れられない');

  r := public.save_payslip(slip, member_a, 'salary', 2026, 9, '2026-10-25', null, jsonb_build_array(
         jsonb_build_object('section','earning','name','基本給','amount',300000,'category',1)));
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_item', '行の種類は文字だけ');

  perform set_config('role', 'postgres', true);
  blocked := false;
  begin
    update public.payslip_items set category = 'commute' where payslip_id = slip and section = 'deduction' and name = '協会けんぽ';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '控除の行に支給の種類は入らない（DB の検査）');

  -- 送った明細の訂正版に、行の種類が写る
  update public.payslips set status = 'sent', sent_at = now(), approved_by = 'a0000000-0000-4000-8000-000000000002', approved_at = now() where id = slip;
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  r := public.start_payslip_correction(slip);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '訂正版を作れる');
  fix := (r ->> 'payslip_id')::uuid;
  perform pg_temp.assert(
    (select category from public.payslip_items where payslip_id = fix and name = '協会けんぽ') = 'social',
    '訂正版に行の種類が写る');

  -- ── 2. 本人の年末調整の申告 ────────────────────────────────
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  insert into public.year_end_submissions (organization_id, member_id, year, declaration, status)
  values (org, member_a, 2026, '{"spouse":null}'::jsonb, 'draft')
  returning id into sub;
  perform pg_temp.assert(sub is not null, '本人は自分の申告を作れる');

  blocked := false;
  begin
    insert into public.year_end_submissions (organization_id, member_id, year)
    values (org, viewer_a, 2026);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他人の申告は作れない');

  blocked := false;
  begin
    update public.year_end_submissions set status = 'accepted', accepted_at = now() where id = sub;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '本人は自分の申告を取り込み済みにできない');

  update public.year_end_submissions
     set status = 'submitted', submitted_at = now(), electronic_consent_at = now(),
         declaration = '{"spouse":null,"lifeNew":80000}'::jsonb
   where id = sub;
  perform pg_temp.assert(
    (select status from public.year_end_submissions where id = sub) = 'submitted',
    '本人は申告を直して出せる・同意できる');

  -- 閲覧専用・他社には見えない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114');
  select count(*) into seen from public.year_end_submissions;
  perform pg_temp.assert(seen = 0, '閲覧専用（viewer）には他人の申告が見えない');
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  select count(*) into seen from public.year_end_submissions;
  perform pg_temp.assert(seen = 0, '他社のオーナーには申告が見えない');

  -- オーナー: 読める。中身・同意は変えられない。取り込み・差し戻しはできる（045 で admin から変えた）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  select count(*) into seen from public.year_end_submissions;
  perform pg_temp.assert(seen = 1, 'オーナーは申告を読める');
  -- admin には申告が見えない（給与はオーナーだけ。045）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  select count(*) into seen from public.year_end_submissions;
  perform pg_temp.assert(seen = 0, 'admin には申告が見えない（045）');
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');

  blocked := false;
  begin
    update public.year_end_submissions set declaration = '{}'::jsonb where id = sub;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも申告の中身は変えられない');

  blocked := false;
  begin
    update public.year_end_submissions set electronic_consent_at = null where id = sub;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも電子交付の同意は変えられない');

  update public.year_end_submissions
     set status = 'accepted', accepted_at = now(), accepted_by = '11111111-1111-4111-8111-111111111112'
   where id = sub;
  perform pg_temp.assert(
    (select status from public.year_end_submissions where id = sub) = 'accepted',
    'admin は取り込み済みにできる');

  -- 取り込まれた後: 本人は中身を変えられない。同意だけ変えられる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  blocked := false;
  begin
    update public.year_end_submissions set declaration = '{"spouse":null,"lifeNew":1}'::jsonb where id = sub;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '取り込まれた後、本人は申告を直せない');

  update public.year_end_submissions set electronic_consent_at = null where id = sub;
  perform pg_temp.assert(
    (select electronic_consent_at from public.year_end_submissions where id = sub) is null,
    '取り込まれた後も、本人は同意をやめられる');

  blocked := false;
  begin
    update public.year_end_submissions set year = 2025 where id = sub;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '申告の人・年は変えられない');

  blocked := false;
  begin
    delete from public.year_end_submissions where id = sub;
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '申告は削除できない');

  -- ── 3. 源泉徴収票の交付 ────────────────────────────────────
  perform set_config('role', 'postgres', true);
  insert into public.files (organization_id, provider, bucket, path, filename, mime_type, size_bytes)
  values (org, 'supabase', 'documents', 'payroll/2026/withholding-slips/test.pdf', 'test.pdf', 'application/pdf', 100)
  returning id into file_;
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  blocked := false;
  begin
    insert into public.withholding_slip_deliveries (organization_id, member_id, year, file_id)
    values (org, member_a, 2026, file_);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '本人は交付を作れない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  insert into public.withholding_slip_deliveries (organization_id, member_id, year, file_id, adjusted)
  values (org, member_a, 2026, file_, true)
  returning id into delivery;
  perform pg_temp.assert(delivery is not null, 'オーナーは交付できる');

  blocked := false;
  begin
    update public.withholding_slip_deliveries set adjusted = false where id = delivery;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '交付の記録は書き換えられない');

  update public.withholding_slip_deliveries set superseded_at = now() where id = delivery;
  perform pg_temp.assert(
    (select superseded_at from public.withholding_slip_deliveries where id = delivery) is not null,
    '作り直したときに「前の交付」にできる');

  blocked := false;
  begin
    update public.withholding_slip_deliveries set superseded_at = null where id = delivery;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '前の交付を元に戻すことはできない');

  blocked := false;
  begin
    insert into public.withholding_slip_deliveries (organization_id, member_id, year, file_id)
    values (org, 'b0000000-0000-4000-8000-000000000002', 2026, file_);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他社のメンバーに交付できない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  select count(*) into seen from public.withholding_slip_deliveries;
  perform pg_temp.assert(seen = 1, '本人は自分の交付を読める');
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114');
  select count(*) into seen from public.withholding_slip_deliveries;
  perform pg_temp.assert(seen = 0, '閲覧専用（viewer）には他人の交付が見えない');

  -- ── 4. 振込先 ──────────────────────────────────────────────
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  insert into public.member_payroll_profiles (organization_id, member_id, payee_account)
  values (org, viewer_a, '{"bankCode":"0001","accountNumber":"1234567"}'::jsonb);
  perform pg_temp.assert(
    (select payee_account ->> 'bankCode' from public.member_payroll_profiles where member_id = viewer_a) = '0001',
    '振込先だけの給与設定の行を作れる（ほかの欄は既定）');

  blocked := false;
  begin
    update public.member_payroll_profiles set payee_account = '"0001"'::jsonb where member_id = viewer_a;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '振込先はオブジェクトだけ');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  select count(*) into seen from public.member_payroll_profiles;
  perform pg_temp.assert(seen = 0, '本人（member）には給与設定（振込先を含む）が見えない');

  perform set_config('role', 'postgres', true);
end;
$$;

select '032_assert_payroll_self_service.sql: 全アサーション合格' as result;
