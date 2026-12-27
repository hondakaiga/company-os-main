-- =============================================================================
-- 054 社内規定（ADR 0044）
-- 010 の検証データ（A 社: owner 111 / admin 112 / member 113 / viewer 114、B 社: owner 221）を使う。最後に元に戻す。
--
-- 【ここで確かめること】
--   - 登録・直す・消すはオーナーだけ（管理者・社員はできない）
--   - 「全員」の規定は会社の全員が見られる。「選んだ人だけ」は選ばれた人とオーナーだけ
--   - 見られる人の一覧は、オーナーと本人の行だけ見える
--   - PDF の差し替えで前の場所を返す。他社の場所は渡せない。他社からは見えない・書けない
--   - 消すと一覧から消え、監査ログに残る。表に直接は書けない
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
  owner_b constant uuid := '22222222-2222-4222-8222-222222222221';
  member_a_mid constant uuid := 'a0000000-0000-4000-8000-000000000003';
  member_b_mid constant uuid := 'b0000000-0000-4000-8000-000000000002';
  r jsonb;
  open_id uuid;
  closed_id uuid;
  seen integer;
begin
  perform set_config('role', 'authenticated', true);

  -- ── 登録できるのはオーナーだけ ─────────────────────────────
  perform auth.set_test_user(admin_a);
  r := app.save_company_policy(org_a, null, '就業規則', null, 'all', null, org_a || '/x.pdf', 'x.pdf', 1000);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', '管理者は登録できない（オーナーだけ）');
  perform auth.set_test_user(member_a);
  r := app.save_company_policy(org_a, null, '就業規則', null, 'all', null, org_a || '/x.pdf', 'x.pdf', 1000);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', '社員は登録できない');

  perform auth.set_test_user(owner_a);
  r := app.save_company_policy(org_a, null, ' 就業規則 ', ' 全社員向け ', 'all', null, org_a || '/a1.pdf', 'shugyo.pdf', 12345);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), 'オーナーは登録できる');
  open_id := (r->>'id')::uuid;
  perform pg_temp.assert(exists (select 1 from public.company_policies where id = open_id and title = '就業規則' and description = '全社員向け'),
    '件名と説明は前後の空白を落とす');

  r := app.save_company_policy(org_a, null, '', null, 'all', null, org_a || '/a2.pdf', 'a.pdf', 10);
  perform pg_temp.assert(r->>'reason' = 'title_invalid', '件名は必須');
  r := app.save_company_policy(org_a, null, '社宅規定', null, 'all', null, null, null, null);
  perform pg_temp.assert(r->>'reason' = 'file_required', '新しく登録するときは PDF が要る');
  r := app.save_company_policy(org_a, null, '社宅規定', null, 'all', null, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/a.pdf', 'a.pdf', 10);
  perform pg_temp.assert(r->>'reason' = 'file_invalid', '他社の場所は渡せない');
  r := app.save_company_policy(org_a, null, '社宅規定', null, 'all', null, org_a || '/a.pdf', 'a.pdf', 26214401);
  perform pg_temp.assert(r->>'reason' = 'file_invalid', 'PDF は 25MB まで');
  r := app.save_company_policy(org_a, null, '社宅規定', null, 'selected', '{}', org_a || '/a.pdf', 'a.pdf', 10);
  perform pg_temp.assert(r->>'reason' = 'viewers_required', '「選んだ人だけ」は 1 人以上選ぶ');
  r := app.save_company_policy(org_a, null, '社宅規定', null, 'selected', array[member_b_mid], org_a || '/a.pdf', 'a.pdf', 10);
  perform pg_temp.assert(r->>'reason' = 'viewer_invalid', '他社の人は選べない');

  r := app.save_company_policy(org_a, null, '社宅規定', null, 'selected', array[member_a_mid, member_a_mid], org_a || '/b1.pdf', 'shataku.pdf', 2000);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), '見られる人を選んで登録できる');
  closed_id := (r->>'id')::uuid;
  select count(*) into seen from public.company_policy_viewers where policy_id = closed_id;
  perform pg_temp.assert(seen = 1, '同じ人を 2 回選んでも 1 行');

  -- ── 見られる範囲 ─────────────────────────────────────────
  perform auth.set_test_user(member_a);
  select count(*) into seen from public.company_policies where organization_id = org_a;
  perform pg_temp.assert(seen = 2, '選ばれた社員は全員向けと自分向けの 2 件が見える');
  select count(*) into seen from public.company_policy_viewers where policy_id = closed_id;
  perform pg_temp.assert(seen = 1, '選ばれた本人は自分の行が見える');

  perform auth.set_test_user(viewer_a);
  select count(*) into seen from public.company_policies where organization_id = org_a;
  perform pg_temp.assert(seen = 1, '選ばれていない人は全員向けだけ見える');
  perform pg_temp.assert(not app.can_view_company_policy(closed_id), '選ばれていない人は「選んだ人だけ」の規定を見られない');
  select count(*) into seen from public.company_policy_viewers;
  perform pg_temp.assert(seen = 0, '選ばれていない人には見られる人の一覧も見えない');

  perform auth.set_test_user(admin_a);
  perform pg_temp.assert(not app.can_view_company_policy(closed_id), '管理者でも選ばれていなければ見られない');

  perform auth.set_test_user(owner_a);
  select count(*) into seen from public.company_policies where organization_id = org_a;
  perform pg_temp.assert(seen = 2, 'オーナーは全部見える');

  perform auth.set_test_user(owner_b);
  select count(*) into seen from public.company_policies where organization_id = org_a;
  perform pg_temp.assert(seen = 0, '他社からは見えない');
  r := app.save_company_policy(org_a, null, 'x', null, 'all', null, org_a || '/z.pdf', 'z.pdf', 10);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', '他社のオーナーは登録できない');
  r := app.delete_company_policy(open_id);
  perform pg_temp.assert(r->>'reason' = 'not_found', '他社のオーナーは消せない');

  -- ── 直す・差し替える ─────────────────────────────────────
  perform auth.set_test_user(owner_a);
  r := app.save_company_policy(org_a, closed_id, '社宅規定（2027年版）', null, 'all', null, null, null, null);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false) and r->'replaced_path' = 'null'::jsonb, 'PDF を変えずに直せる（前の場所は返さない）');
  select count(*) into seen from public.company_policy_viewers where policy_id = closed_id;
  perform pg_temp.assert(seen = 0, '全員向けに変えると、見られる人の一覧は空になる');
  r := app.save_company_policy(org_a, closed_id, '社宅規定（2027年版）', null, 'all', null, org_a || '/b2.pdf', 'shataku2.pdf', 3000);
  perform pg_temp.assert(r->>'replaced_path' = org_a || '/b1.pdf', 'PDF を差し替えると前の場所を返す');
  perform pg_temp.assert(exists (select 1 from public.company_policies where id = closed_id and storage_path = org_a || '/b2.pdf' and file_size = 3000),
    '新しい PDF に置き換わる');

  -- ── 消す ─────────────────────────────────────────────
  perform auth.set_test_user(admin_a);
  r := app.delete_company_policy(open_id);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', '管理者は消せない');
  perform auth.set_test_user(owner_a);
  r := app.delete_company_policy(open_id);
  perform pg_temp.assert(coalesce((r->>'ok')::boolean, false), 'オーナーは消せる');
  perform pg_temp.assert(not app.can_view_company_policy(open_id), '消した規定はオーナーにも見えない');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert((select count(*) from public.audit_logs where target_type = 'company_policy'
                            and target_id in (open_id::text, closed_id::text)) = 5,
    '登録・直す・消すは監査ログに残る');
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user(owner_a);
  begin
    insert into public.company_policies (organization_id, title, storage_path, file_name, file_size)
      values (org_a, 'x', org_a || '/y.pdf', 'y.pdf', 1);
    perform pg_temp.assert(false, '表に直接は書けない');
  exception when insufficient_privilege then
    perform pg_temp.assert(true, '表に直接は書けない（関数だけ）');
  end;
  perform pg_temp.assert(not has_function_privilege('anon', 'public.save_company_policy(uuid, uuid, text, text, text, uuid[], text, text, bigint)', 'execute'),
    'ログインしていない人は関数を呼べない');

  -- 後片付け
  perform set_config('role', 'postgres', true);
  delete from public.company_policy_viewers where organization_id = org_a;
  delete from public.company_policies where organization_id = org_a;
end;
$$;

\echo ' 社内規定（054）に合格しました'
