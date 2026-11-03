-- =============================================================================
-- 044 メンバーのよみがな（display_name_kana）
-- 010 の検証データ（A 社: owner / admin / member、B 社: owner）を使う。
-- 直せるのは表示名と同じくオーナーだけ。他社のオーナーからは見えも直せもしない。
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
  owner_a constant uuid := '11111111-1111-4111-8111-111111111111';
  admin_a constant uuid := '11111111-1111-4111-8111-111111111112';
  member_a constant uuid := '11111111-1111-4111-8111-111111111113';
  owner_b constant uuid := '22222222-2222-4222-8222-222222222221';
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  changed integer;
  blocked boolean;
begin
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user(owner_a);
  update public.organization_members set display_name_kana = 'やまだ たろう' where id = member_a_id;
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 1
      and (select display_name_kana from public.organization_members where id = member_a_id) = 'やまだ たろう',
    'オーナーはメンバーのよみがなを入れられる');

  blocked := false;
  begin
    update public.organization_members set display_name_kana = repeat('あ', 51) where id = member_a_id;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'よみがなは 50 文字まで');

  blocked := false;
  begin
    update public.organization_members set display_name_kana = '   ' where id = member_a_id;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '空白だけのよみがなは入らない（消すときは null）');

  perform auth.set_test_user(admin_a);
  update public.organization_members set display_name_kana = 'かいざん' where id = member_a_id;
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, '管理者はよみがなを直せない（表示名と同じくオーナーだけ）');

  perform auth.set_test_user(member_a);
  update public.organization_members set display_name_kana = 'かいざん' where id = member_a_id;
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, '本人もよみがなを直せない');

  perform auth.set_test_user(owner_b);
  update public.organization_members set display_name_kana = 'たしゃ' where id = member_a_id;
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, '他社のオーナーは直せない');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select display_name_kana from public.organization_members where id = member_a_id) = 'やまだ たろう',
    'よみがなは変わっていない');
  update public.organization_members set display_name_kana = null where id = member_a_id;
end;
$$;

\echo ' メンバーのよみがな（044）に合格しました'
