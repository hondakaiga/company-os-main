-- =============================================================================
-- 047 できることを 28 項目に分けた（ADR 0032）
--   1. 分ける前の項目を、同じことができる分けた後の項目へ置き換える（app.split_legacy_capabilities）
--   2. 役職の無い人の既定は、分ける前と同じ（分けた項目は元の項目と同じロール）
--   3. 分けた項目を 1 つだけ持つ役職は、その操作だけができる（関数と RLS）
--   4. 一緒に付くもの（app.role_grants）
-- 010 の検証データ（A 社: owner / admin / member / viewer）を使う。最後に元に戻す。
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

-- ── 1. 置き換え ─────────────────────────────────────────────
do $$
begin
  perform pg_temp.assert(array_length(app.capabilities_all(), 1) = 32, 'できることは 32 項目（049 でシフトの取り込み、050 で希望休、053 で店舗の実績の見る・直すを足した）');
  perform pg_temp.assert(not ('organization.manage' = any (app.capabilities_for_roles())), '会社設定は役職に付けられない');
  perform pg_temp.assert(
    app.split_legacy_capabilities(array['performance.manage']) = array['performance.proxy', 'performance.submission', 'report.export'],
    '実績の代理入力・提出設定 → 代理入力 ＋ 提出設定 ＋ 集計・CSV');
  perform pg_temp.assert(
    app.split_legacy_capabilities(array['master.manage']) = array['master.bank', 'master.expense', 'master.partners', 'master.performance'],
    'マスタ → 取引先 ＋ 経費の分類 ＋ 振込先 ＋ 実績のマスタ');
  perform pg_temp.assert(
    app.split_legacy_capabilities(array['payslip.manage']) = array['payroll.profile', 'payroll.year_end', 'payslip.manage', 'payslip.view_all'],
    '給与明細 → 明細 ＋ 全員分 ＋ 人ごとの設定 ＋ 年末調整');
  perform pg_temp.assert(
    app.split_legacy_capabilities(array['invoice.send']) = array['email.view', 'invoice.payment', 'invoice.send', 'report.export'],
    '請求書の送信 → 送信 ＋ 入金 ＋ メールの記録 ＋ 集計・CSV');
  perform pg_temp.assert(
    app.split_legacy_capabilities(array['expense.create', 'expense.approve']) = array['expense.approve', 'expense.create', 'expense.proxy', 'report.export'],
    '経費の承認 → 承認 ＋ 代理入力 ＋ 集計・CSV');
  perform pg_temp.assert(
    app.split_legacy_capabilities(array['expense.create', 'performance.create']) = array['expense.create', 'performance.create'],
    '作るだけの役職は変わらない（集計・CSV は付かない）');
  perform pg_temp.assert(app.split_legacy_capabilities('{}') = '{}', '空の役職は空のまま');
end;
$$;

-- ── 2. 役職の無い人の既定 ──────────────────────────────────────
do $$
declare
  cap text;
begin
  -- member: 経費の申請と実績の登録だけ（048 で請求書を外した）
  foreach cap in array app.capabilities_all() loop
    perform pg_temp.assert(
      app.capability_default('member', cap) = (cap in ('expense.create', 'performance.create')),
      format('member の既定: %s', cap));
  end loop;
  -- owner: すべて
  foreach cap in array app.capabilities_all() loop
    perform pg_temp.assert(app.capability_default('owner', cap), format('owner の既定: %s', cap));
  end loop;
  -- admin（古い行）: 会社設定と給与のほかすべて
  foreach cap in array app.capabilities_all() loop
    perform pg_temp.assert(
      app.capability_default('admin', cap) = not (cap in ('organization.manage', 'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end')),
      format('admin の既定: %s', cap));
  end loop;
  -- viewer（古い行）: 全員分を見る 3 つと集計・CSV
  foreach cap in array app.capabilities_all() loop
    perform pg_temp.assert(
      app.capability_default('viewer', cap) = (cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all', 'report.export')),
      format('viewer の既定: %s', cap));
  end loop;
end;
$$;

-- ── 3・4. 役職で 1 つずつ ──────────────────────────────────────
do $$
declare
  org_a constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  owner_a constant uuid := '11111111-1111-4111-8111-111111111111';
  member_a constant uuid := '11111111-1111-4111-8111-111111111113';
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  role_id uuid;
  blocked boolean;
  seen integer;
  total_invoices integer;
  total_payslips integer;
begin
  select count(*) into total_invoices from public.invoices where organization_id = org_a;
  select count(*) into total_payslips from public.payslips where organization_id = org_a;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_a);
  insert into public.organization_roles (organization_id, name, capabilities)
    values (org_a, '分けた項目の確認', array['master.bank']) returning id into role_id;
  update public.organization_members set custom_role_id = role_id where id = member_a_id;

  -- 振込先だけ
  perform auth.set_test_user(member_a);
  insert into public.bank_accounts (organization_id, label, bank_name, bank_branch, account_type, account_number, account_holder)
    values (org_a, '検証', '検証銀行', '本店', 'ordinary', '1234567', 'ケンショウ');
  get diagnostics seen = row_count;
  perform pg_temp.assert(seen = 1, '「振込先」だけの役職は振込先を登録できる');
  blocked := false;
  begin
    insert into public.partners (organization_id, name) values (org_a, '検証の取引先');
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '「振込先」だけの役職は取引先を登録できない');
  perform pg_temp.assert(not app.has_capability(org_a, 'master.performance'), '「振込先」だけの役職は実績のマスタを直せない');

  -- 入金の記録だけ: 請求書の全員分を見られる（一緒に付く）が、送信はできない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['invoice.payment'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'invoice.view_all'), '入金の記録には、請求書の全員分を見るが付く');
  perform pg_temp.assert(not app.has_capability(org_a, 'invoice.send'), '入金の記録だけでは送信できない');
  perform pg_temp.assert(not app.has_capability(org_a, 'email.view'), '入金の記録だけではメールの記録は見られない');
  select count(*) into seen from public.invoices where organization_id = org_a;
  perform pg_temp.assert(seen = total_invoices, '入金の記録の役職には請求書がすべて見える（RLS）');

  -- 送信: 作る・全員分・メールの記録が付く。入金は付かない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['invoice.send'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'invoice.create') and app.has_capability(org_a, 'invoice.view_all')
    and app.has_capability(org_a, 'email.view'), '送信には、作る・全員分を見る・メールの記録が付く');
  perform pg_temp.assert(not app.has_capability(org_a, 'invoice.payment'), '送信だけでは入金を記録できない');

  -- 提出設定だけ: 提出設定は直せる。実績の全員分・作るが付く。代理入力はできない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['performance.submission'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(
    (app.set_submission_setting(member_a_id, true, array['mon'], null, false)->>'ok')::boolean,
    '「提出設定」の役職は提出設定を直せる（関数の判定）');
  perform pg_temp.assert(app.has_capability(org_a, 'performance.view_all') and app.has_capability(org_a, 'performance.create'),
    '提出設定には、実績の全員分を見る・作るが付く');
  perform pg_temp.assert(not app.has_capability(org_a, 'performance.proxy'), '提出設定だけでは代理入力できない');

  -- 代理入力だけ: 提出設定は直せない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['performance.proxy'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(
    app.set_submission_setting(member_a_id, true, array['mon'], null, false)->>'reason' = 'insufficient_role',
    '「代理入力」だけの役職は提出設定を直せない（関数の判定）');

  -- 経費の代理入力だけ: 経費の全員分・作るが付く。承認はできない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['expense.proxy'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'expense.view_all') and app.has_capability(org_a, 'expense.create'),
    '経費の代理入力には、全員分を見る・作るが付く');
  perform pg_temp.assert(not app.has_capability(org_a, 'expense.approve'), '経費の代理入力だけでは承認できない');

  -- 給与明細の全員分を見るだけ: 見られるが、作れない・人ごとの設定は見られない
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['payslip.view_all'] where id = role_id;
  perform auth.set_test_user(member_a);
  select count(*) into seen from public.payslips where organization_id = org_a;
  perform pg_temp.assert(seen = total_payslips, '「給与明細の全員分を見る」の役職には明細がすべて見える（RLS）');
  perform pg_temp.assert(not app.has_capability(org_a, 'payslip.manage'), '見るだけでは明細を作れない');
  perform pg_temp.assert(not app.has_capability(org_a, 'payroll.profile'), '見るだけでは人ごとの給与設定を見られない');

  -- 年末調整: 全員分の明細・人ごとの設定が付く
  perform auth.set_test_user(owner_a);
  update public.organization_roles set capabilities = array['payroll.year_end'] where id = role_id;
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(app.has_capability(org_a, 'payslip.view_all') and app.has_capability(org_a, 'payroll.profile'),
    '年末調整には、明細の全員分を見る・人ごとの給与設定が付く');
  perform pg_temp.assert(not app.has_capability(org_a, 'payslip.manage'), '年末調整だけでは明細を作れない');

  -- 後片付け
  perform set_config('role', 'postgres', true);
  update public.organization_members set custom_role_id = null where id = member_a_id;
  delete from public.bank_accounts where organization_id = org_a and label = '検証';
  delete from public.organization_roles where id = role_id;
end;
$$;

\echo ' できることの分け方（047）に合格しました'
