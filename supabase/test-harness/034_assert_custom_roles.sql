-- =============================================================================
-- 会社ごとに自由に作る役職（043・ADR 0030）と、鍵の仕組み
-- 046 から役職は鍵の無い標準の機能（ADR 0032）。鍵の仕組みは、これからの有料機能のために残している。
-- 010 の検証データ（A 社: owner / admin / member / viewer、B 社: owner / member）を使う。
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
  org_b constant uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  owner_a constant uuid := '11111111-1111-4111-8111-111111111111';
  admin_a constant uuid := '11111111-1111-4111-8111-111111111112';
  member_a constant uuid := '11111111-1111-4111-8111-111111111113';
  viewer_a constant uuid := '11111111-1111-4111-8111-111111111114';
  owner_b constant uuid := '22222222-2222-4222-8222-222222222221';
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  admin_a_id constant uuid := 'a0000000-0000-4000-8000-000000000002';
  store_role uuid;
  leader_role uuid;
  blocked boolean;
  seen integer;
  total_expenses integer;
  own_expenses integer;
begin
  select count(*) into total_expenses from public.expenses where organization_id = org_a;
  select count(*) into own_expenses from public.expenses
   where organization_id = org_a and (payer_member_id = member_a_id or created_by = member_a);

  perform set_config('role', 'authenticated', true);

  -- ---------------------------------------------------------------------------
  -- 役職の無い人の判定（ロールの既定）
  -- ---------------------------------------------------------------------------
  perform auth.set_test_user(owner_a);
  perform pg_temp.assert(app.has_capability(org_a, 'organization.manage'), 'オーナーは会社設定を直せる');
  perform auth.set_test_user(admin_a);
  perform pg_temp.assert(app.has_capability(org_a, 'expense.approve') and not app.has_capability(org_a, 'organization.manage'),
    'admin は、これまでどおり承認できて会社設定は直せない');
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'expense.create') and not app.has_capability(org_a, 'expense.view_all'),
    'member は、申請できて全員分は見られない');
  perform auth.set_test_user(viewer_a);
  perform pg_temp.assert(app.has_capability(org_a, 'expense.view_all') and not app.has_capability(org_a, 'expense.create'),
    'viewer は、全員分を見られて申請はできない');

  -- 鍵は画面・API から入れられない（オーナーでも）
  perform auth.set_test_user(owner_a);
  blocked := false;
  begin
    insert into public.organization_licenses (organization_id, license_key, features)
      values (org_a, 'RKY1.abc.def', array['custom_roles']);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも鍵を入れられない');

  -- ---------------------------------------------------------------------------
  -- 鍵の形の検査（DB の管理者。SQL Editor と同じ）。役職とは関係しない
  -- ---------------------------------------------------------------------------
  perform set_config('role', 'postgres', true);
  -- 鍵の中身（会社の番号・機能）と行が一致しないものは入らない（DB とアプリの判定を食い違わせない）
  blocked := false;
  begin
    insert into public.organization_licenses (organization_id, license_key, features)
      values (org_a, 'RKY1.eyJ2IjoxLCJvcmciOiJiYmJiYmJiYi1iYmJiLTRiYmItOGJiYi1iYmJiYmJiYmJiYmIiLCJmZWF0dXJlcyI6WyJjdXN0b21fcm9sZXMiXSwiaXNzdWVkIjoiMjAyNi0xMS0wMiJ9.c2lnbmF0dXJl', array['custom_roles']);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '別の会社の鍵は入らない');
  blocked := false;
  begin
    insert into public.organization_licenses (organization_id, license_key, features)
      values (org_a, 'RKY1.dGVzdA.c2lnbmF0dXJl', array['custom_roles']);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '形の崩れた鍵は入らない');
  perform set_config('role', 'authenticated', true);

  -- オーナーは役職を作れる（鍵は要らない。046）
  perform auth.set_test_user(owner_a);
  insert into public.organization_roles (organization_id, name, capabilities, sort_order)
    values (org_a, '店長', array['expense.create', 'performance.create', 'performance.view_all'], 1)
    returning id into store_role;
  insert into public.organization_roles (organization_id, name, capabilities, sort_order)
    values (org_a, 'リーダー', array['expense.create', 'expense.approve'], 2)
    returning id into leader_role;
  perform pg_temp.assert(store_role is not null and leader_role is not null, '鍵が無くても、オーナーは役職を作れる');

  blocked := false;
  begin
    insert into public.organization_roles (organization_id, name, capabilities)
      values (org_a, '副社長', array['organization.manage']);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '役職に「会社設定」は付けられない（オーナーだけ）');

  blocked := false;
  begin
    insert into public.organization_roles (organization_id, name, capabilities)
      values (org_a, '謎', array['expense.delete_everything']);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '一覧に無いできることは付けられない');

  -- 分ける前の名前（047 で分けた）は付けられない
  blocked := false;
  begin
    insert into public.organization_roles (organization_id, name, capabilities)
      values (org_a, '古い名前', array['performance.manage']);
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '分ける前の「実績の代理入力・提出設定」は付けられない（047）');

  -- admin は役職を作れない
  perform auth.set_test_user(admin_a);
  blocked := false;
  begin
    insert into public.organization_roles (organization_id, name, capabilities) values (org_a, '管理者が作る', '{}');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'admin は役職を作れない');

  -- 他社からは見えず、作れない
  perform auth.set_test_user(owner_b);
  select count(*) into seen from public.organization_roles;
  perform pg_temp.assert(seen = 0, '他社のオーナーには役職が見えない');
  blocked := false;
  begin
    insert into public.organization_roles (organization_id, name, capabilities) values (org_a, '乗っ取り', '{}');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他社のオーナーは、この会社の役職を作れない');

  -- B 社のオーナーは、鍵が無くても自分の会社の役職を作れる
  insert into public.organization_roles (organization_id, name, capabilities) values (org_b, 'B社の役職', '{}');
  select count(*) into seen from public.organization_roles where organization_id = org_b;
  perform pg_temp.assert(seen = 1, 'B 社のオーナーは自分の会社の役職を作れる（鍵は要らない）');
  perform auth.set_test_user(owner_a);
  select count(*) into seen from public.organization_roles where organization_id = org_b;
  perform pg_temp.assert(seen = 0, 'A 社のオーナーには B 社の役職が見えない');

  -- ---------------------------------------------------------------------------
  -- 役職を付ける
  -- ---------------------------------------------------------------------------
  perform auth.set_test_user(owner_a);
  update public.organization_members set custom_role_id = store_role where id = member_a_id;

  blocked := false;
  begin
    update public.organization_members set custom_role_id = store_role where id = admin_a_id;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '役職を付けられるのはロールが member の人だけ');

  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'performance.view_all'), '店長は実績の全員分を見られる');
  perform pg_temp.assert(not app.has_capability(org_a, 'expense.view_all'), '店長は経費の全員分を見られない');
  perform pg_temp.assert(not app.has_capability(org_a, 'expense.approve'), '店長は経費を承認できない');
  perform pg_temp.assert(not app.has_capability(org_a, 'organization.manage'), '店長は会社設定を直せない');
  select count(*) into seen from public.expenses where organization_id = org_a;
  perform pg_temp.assert(seen = own_expenses, '店長に見える経費は自分の分だけ（RLS）');

  -- 店長の人は、役職を自分で直せない
  blocked := false;
  begin
    update public.organization_roles set capabilities = app.capabilities_for_roles() where id = store_role;
    get diagnostics seen = row_count;
    blocked := seen = 0;
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '役職の人は、役職のできることを自分で広げられない');

  -- リーダー（承認できる）: 承認に要る「経費の全員分を見る」は承認から引き継ぐ
  perform auth.set_test_user(owner_a);
  update public.organization_members set custom_role_id = leader_role where id = member_a_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'expense.approve'), 'リーダーは経費を承認できる');
  perform pg_temp.assert(app.has_capability(org_a, 'expense.view_all'), 'リーダーは承認のため経費の全員分を見られる');
  perform pg_temp.assert(not app.has_capability(org_a, 'payslip.manage'), 'リーダーは給与明細を扱えない');
  select count(*) into seen from public.expenses where organization_id = org_a;
  perform pg_temp.assert(seen = total_expenses, 'リーダーには会社の経費がすべて見える（RLS）');
  select count(*) into seen from public.payslips where organization_id = org_a and member_id <> member_a_id;
  perform pg_temp.assert(seen = 0, 'リーダーには他人の給与明細が見えない（RLS）');

  -- 関数の中の判定も役職に従う（提出設定は performance.submission。047）
  perform pg_temp.assert(
    app.set_submission_setting(member_a_id, true, array['mon'], null, false)->>'reason' = 'insufficient_role',
    'リーダーは提出設定を直せない（関数の判定）');

  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = capabilities || array['performance.submission'] where id = leader_role;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(
    (app.set_submission_setting(member_a_id, true, array['mon'], null, false)->>'ok')::boolean,
    '役職に「提出設定・出勤予定」を足すと、提出設定を直せる（関数の判定）');

  -- 役職を外す（無効）と、何もできない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set is_active = false where id = leader_role;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(not app.has_capability(org_a, 'expense.create'), '無効にした役職の人は何もできない');
  perform auth.set_test_user(owner_a);
  update public.organization_roles set is_active = true where id = leader_role;

  -- ---------------------------------------------------------------------------
  -- 鍵の有無で役職の効き方は変わらない（046。鍵を入れても取り消しても同じ）
  -- ---------------------------------------------------------------------------
  perform set_config('role', 'postgres', true);
  insert into public.organization_licenses (organization_id, license_key, features)
    values (org_a, 'RKY1.eyJ2IjoxLCJvcmciOiJhYWFhYWFhYS1hYWFhLTRhYWEtOGFhYS1hYWFhYWFhYWFhYWEiLCJmZWF0dXJlcyI6WyJjdXN0b21fcm9sZXMiXSwiaXNzdWVkIjoiMjAyNi0xMS0wMiJ9.c2lnbmF0dXJl', array['custom_roles']);
  update public.organization_licenses set revoked_at = now() where organization_id = org_a;
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'expense.approve'), '鍵を取り消しても、リーダーは役職どおり承認できる');
  select count(*) into seen from public.expenses where organization_id = org_a;
  perform pg_temp.assert(seen = total_expenses, '鍵を取り消しても、リーダーには会社の経費がすべて見える');

  perform auth.set_test_user(owner_a);
  update public.organization_roles set name = '店長（直した）' where id = store_role;
  get diagnostics seen = row_count;
  perform pg_temp.assert(seen = 1, '鍵が無くても、オーナーは役職を直せる');

  -- ---------------------------------------------------------------------------
  -- 別の会社へ移せない（A 社のオーナーが B 社にも所属しているとき）
  -- ---------------------------------------------------------------------------
  perform set_config('role', 'postgres', true);
  insert into public.organization_members (id, organization_id, user_id, invited_email, display_name, role)
    values ('b0000000-0000-4000-8000-0000000000a1', org_b, owner_a, 'owner-a@a.example.com', 'A社オーナー（B社では閲覧）', 'viewer');
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_a);

  blocked := false;
  begin
    update public.organization_roles set organization_id = org_b where id = store_role;
    get diagnostics seen = row_count;
    blocked := seen = 0;
  exception when check_violation or insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '役職を別の会社へ移せない');

  blocked := false;
  begin
    update public.organization_members set organization_id = org_b where id = admin_a_id;
    get diagnostics seen = row_count;
    blocked := seen = 0;
  exception when check_violation or insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'メンバーを別の会社へ移せない');

  perform set_config('role', 'postgres', true);
  delete from public.organization_members where id = 'b0000000-0000-4000-8000-0000000000a1';

  -- 後片付け（ほかの検証に影響させない）
  perform set_config('role', 'postgres', true);
  update public.organization_members set custom_role_id = null where id = member_a_id;
  delete from public.organization_roles where organization_id = org_b;
end;
$$;

\echo ' 役職（043・046）と鍵の形の検査に合格しました'
