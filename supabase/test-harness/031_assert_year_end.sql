-- =============================================================================
-- 040 年末調整・丙欄・書類に載せる欄: 見られるのは admin 以上だけ・他社のメンバーの行は作れない・形の検査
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
  -- 個人の給与の設定に足した欄（040）
  update public.member_payroll_profiles
     set withholding_column = 'hei', gender = 'female', name_kana = 'サトウ ハナコ',
         address = '東京都品川区1-2-3', hired_on = '2026-04-01', retired_on = null,
         resident_city = '東京都品川区'
   where member_id = 'a0000000-0000-4000-8000-000000000003';
  perform pg_temp.assert(
    (select count(*) from public.member_payroll_profiles where withholding_column = 'hei' and gender = 'female') = 1,
    '丙欄・性別・住所・入社日・住民税の納付先を保存できる（040）');

  blocked := false;
  begin
    update public.member_payroll_profiles set gender = 'other' where member_id = 'a0000000-0000-4000-8000-000000000003';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '性別は決まった値だけ（040）');

  blocked := false;
  begin
    update public.member_payroll_profiles set hired_on = '2026-05-01', retired_on = '2026-04-30'
     where member_id = 'a0000000-0000-4000-8000-000000000003';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '退職日は入社日より後（040）');

  blocked := false;
  begin
    update public.member_payroll_profiles set withholding_column = 'tei' where member_id = 'a0000000-0000-4000-8000-000000000003';
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '所得税の欄は甲・乙・丙だけ（040）');

  perform set_config('role', 'authenticated', true);

  -- admin は年末調整を作れない（給与はオーナーだけ。045）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  blocked := false;
  begin
    insert into public.year_end_adjustments (organization_id, member_id, year, declaration)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003', 2026, '{}'::jsonb);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'admin は年末調整を作れない（045）');

  -- オーナーは自社のメンバーの年末調整を作って読める
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  insert into public.year_end_adjustments (organization_id, member_id, year, declaration)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003', 2026,
          '{"spouse":null}'::jsonb);
  select count(*) into seen from public.year_end_adjustments;
  perform pg_temp.assert(seen = 1, 'オーナーは自社のメンバーの年末調整を作って読める');

  -- 同じ人・同じ年は 1 行だけ
  blocked := false;
  begin
    insert into public.year_end_adjustments (organization_id, member_id, year)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003', 2026);
  exception when unique_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '同じ人・同じ年の年末調整は 1 つだけ');

  -- 確定には日時と結果が要る
  blocked := false;
  begin
    update public.year_end_adjustments set status = 'finalized' where year = 2026;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '確定するときは確定の日時と結果が要る');

  update public.year_end_adjustments
     set status = 'finalized', finalized_at = now(), result = '{"annualTax":0}'::jsonb
   where year = 2026;
  perform pg_temp.assert(
    (select count(*) from public.year_end_adjustments where status = 'finalized') = 1,
    '日時と結果があれば確定できる');

  -- 他社のメンバーの行は作れない
  blocked := false;
  begin
    insert into public.year_end_adjustments (organization_id, member_id, year)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'b0000000-0000-4000-8000-000000000002', 2026);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他社のメンバーの年末調整は作れない');

  -- 本人（member）・閲覧専用（viewer）・他社には見えない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  select count(*) into seen from public.year_end_adjustments;
  perform pg_temp.assert(seen = 0, 'admin には年末調整が見えない（045）');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  select count(*) into seen from public.year_end_adjustments;
  perform pg_temp.assert(seen = 0, '本人（member）には年末調整が見えない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111114');
  select count(*) into seen from public.year_end_adjustments;
  perform pg_temp.assert(seen = 0, '閲覧専用（viewer）には年末調整が見えない');

  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  select count(*) into seen from public.year_end_adjustments;
  perform pg_temp.assert(seen = 0, '他社のオーナーには年末調整が見えない');

  -- member は作れない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  blocked := false;
  begin
    insert into public.year_end_adjustments (organization_id, member_id, year)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000004', 2026);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は年末調整を作れない');

  -- 削除は誰にもできない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  blocked := false;
  begin
    delete from public.year_end_adjustments;
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも年末調整は削除できない');

  perform set_config('role', 'postgres', true);
end;
$$;

select '031_assert_year_end.sql: 全アサーション合格' as result;
