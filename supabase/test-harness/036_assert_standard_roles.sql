-- =============================================================================
-- 045 標準のロールはメンバーとオーナーの 2 つ（ADR 0031）
--   1. 画面・API（authenticated）からは「管理者」「閲覧のみ」を付けられない
--   2. 今いる管理者・閲覧のみの人の移し方
--      - 役職の鍵がある会社（A 社）: 同じことができる役職を作って付ける（給与明細は外す）
--      - 鍵の無い会社（B 社）: メンバーにする
--      - 監査ログに残る。2 回流しても役職は増えない
--   2 は 045 をもう一度流して確かめ、最後に元に戻す（rollback）。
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

-- ── 1. 画面・API からは付けられない ─────────────────────────────
do $$
declare
  owner_a constant uuid := '11111111-1111-4111-8111-111111111111';
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  blocked boolean;
  changed integer;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_a);


  blocked := false;
  begin
    update public.organization_members set role = 'admin', custom_role_id = null where id = member_a_id;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも「管理者」は付けられない');

  blocked := false;
  begin
    update public.organization_members set role = 'viewer', custom_role_id = null where id = member_a_id;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'オーナーでも「閲覧のみ」は付けられない');

  blocked := false;
  begin
    insert into public.organization_members (organization_id, invited_email, display_name, role)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'new-admin@a.example.com', '新しい管理者', 'admin');
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '「管理者」で招待できない');

  insert into public.organization_members (organization_id, invited_email, display_name, role)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'new-member@a.example.com', '新しいメンバー', 'member');
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 1, '「メンバー」では招待できる');

  -- 管理者の行の表示名など、ロール以外は今までどおり直せる
  update public.organization_members set display_name = 'A社管理者' where id = 'a0000000-0000-4000-8000-000000000002';
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 1, '今いる管理者の、ロール以外は直せる');

  perform set_config('role', 'postgres', true);
  delete from public.organization_members where invited_email = 'new-member@a.example.com';
end;
$$;

-- ── 2. 今いる管理者・閲覧のみの人の移し方（045 をもう一度流す） ──────────
begin;

update public.organization_licenses set revoked_at = null
 where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
-- B 社（鍵なし）にも閲覧のみの人を置く
insert into public.organization_members (id, organization_id, invited_email, display_name, role)
values ('b0000000-0000-4000-8000-0000000000b4', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'viewer-b@b.example.com', 'B社閲覧者', 'viewer');
update public.organization_members set custom_role_id = null
 where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and role in ('admin', 'viewer');

\i supabase/migrations/045_standard_roles_member_owner.sql

do $$
declare
  org_a constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  admin_role public.organization_roles%rowtype;
  viewer_role public.organization_roles%rowtype;
begin
  perform pg_temp.assert(
    not exists (select 1 from public.organization_members where role in ('admin', 'viewer')),
    '管理者・閲覧のみの人はいなくなる');

  select r.* into admin_role from public.organization_roles r
    join public.organization_members m on m.custom_role_id = r.id
   where m.id = 'a0000000-0000-4000-8000-000000000002';
  perform pg_temp.assert(admin_role.id is not null and admin_role.name like '管理者%',
    '鍵のある会社: 管理者は役職「管理者」になる');
  perform pg_temp.assert(
    not ('payslip.manage' = any (admin_role.capabilities)) and not ('organization.manage' = any (admin_role.capabilities))
      and 'expense.approve' = any (admin_role.capabilities) and 'audit.view' = any (admin_role.capabilities),
    '役職「管理者」は、会社設定と給与明細のほかはすべてできる');

  select r.* into viewer_role from public.organization_roles r
    join public.organization_members m on m.custom_role_id = r.id
   where m.id = 'a0000000-0000-4000-8000-000000000004';
  perform pg_temp.assert(
    viewer_role.name like '閲覧のみ%'
      and viewer_role.capabilities @> array['expense.view_all', 'invoice.view_all', 'performance.view_all']::text[]
      and cardinality(viewer_role.capabilities) = 3,
    '鍵のある会社: 閲覧のみは役職「閲覧のみ」（全員分を見るだけ）になる');

  perform pg_temp.assert(
    (select role = 'member' and custom_role_id is null from public.organization_members
      where id = 'b0000000-0000-4000-8000-0000000000b4'),
    '鍵の無い会社: 閲覧のみはメンバーになる');

  perform pg_temp.assert(
    (select count(*) from public.audit_logs where action = 'member.role_migrated') = 3,
    '移した 3 人が監査ログに残る');

  -- 移した後の権限（A 社の管理者だった人）
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  perform pg_temp.assert(app.has_capability(org_a, 'expense.approve'), '管理者だった人は、承認を続けられる');
  perform pg_temp.assert(not app.has_capability(org_a, 'payslip.manage'), '管理者だった人は、給与明細を扱えない');
  perform set_config('role', 'postgres', true);
end;
$$;

-- 2 回目は何もしない（役職が増えない）
\i supabase/migrations/045_standard_roles_member_owner.sql

do $$
begin
  perform pg_temp.assert(
    (select count(*) from public.organization_roles
      where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        and (name like '管理者%' or name like '閲覧のみ%')) = 2,
    '2 回流しても役職は増えない');
end;
$$;

rollback;

\echo ' 標準のロール（045）に合格しました'
