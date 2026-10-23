-- =============================================================================
-- 031 人ごとの給与計算の設定: 見られるのは admin 以上だけ・他社のメンバーの行は作れない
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

  -- admin は自社のメンバーの設定を作れる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  insert into public.member_payroll_profiles
    (organization_id, member_id, birth_date, social_insurance, employment_insurance,
     standard_monthly, dependents, resident_tax_june, resident_tax_monthly)
  values
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003',
     '1990-01-15', true, true, 300000, 1, 15000, 12000);
  select count(*) into seen from public.member_payroll_profiles;
  perform pg_temp.assert(seen = 1, 'admin は自社のメンバーの給与設定を作って読める');

  -- admin でも他社のメンバーの行は作れない
  blocked := false;
  begin
    insert into public.member_payroll_profiles (organization_id, member_id)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'b0000000-0000-4000-8000-000000000002');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他社のメンバーの給与設定は作れない');

  -- 標準報酬月額の範囲外は入らない
  blocked := false;
  begin
    update public.member_payroll_profiles set standard_monthly = 10
     where member_id = 'a0000000-0000-4000-8000-000000000003';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '標準報酬月額の範囲外は入らない');

  -- 本人（member）・閲覧専用（viewer）・他社には見えない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  select count(*) into seen from public.member_payroll_profiles;
  perform pg_temp.assert(seen = 0, '本人（member）には給与設定が見えない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111114');
  select count(*) into seen from public.member_payroll_profiles;
  perform pg_temp.assert(seen = 0, '閲覧専用（viewer）には給与設定が見えない');

  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  select count(*) into seen from public.member_payroll_profiles;
  perform pg_temp.assert(seen = 0, '他社のオーナーには見えない');

  -- member は作れない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  blocked := false;
  begin
    insert into public.member_payroll_profiles (organization_id, member_id)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000004');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は給与設定を作れない');

  -- 削除は誰にもできない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  blocked := false;
  begin
    delete from public.member_payroll_profiles;
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも給与設定は削除できない');

  perform set_config('role', 'postgres', true);
end;
$$;
