-- =============================================================================
-- 048 請求書・受け取った請求書・取引先・添付ファイルを、権限のある人だけに見せる（ADR 0033）
-- 010 の検証データ（A 社: owner 111 / admin 112 / member 113 / viewer 114）を使う。最後に元に戻す。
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
  member_a_id constant uuid := 'a0000000-0000-4000-8000-000000000003';
  partner_a uuid;
  owner_inv uuid;
  member_inv uuid;
  owner_file uuid;
  member_file uuid;
  admin_file uuid;
  admin_expense constant uuid := 'a3000000-0000-4000-8000-000000000003';
  role_id uuid;
  r jsonb;
  seen integer;
  total_invoices integer;
  total_partners integer;
  blocked boolean;
  recv uuid;
begin
  -- ── 準備（DB の管理者） ───────────────────────────────────
  select count(*) into total_invoices from public.invoices where organization_id = org_a;
  select count(*) into total_partners from public.partners where organization_id = org_a and deleted_at is null;
  select id into partner_a from public.partners where organization_id = org_a and deleted_at is null limit 1;
  perform pg_temp.assert(total_invoices > 0 and partner_a is not null, '検証用の請求書と取引先がある');

  insert into public.payment_terms (organization_id, code, label, rule)
    values (org_a, 'test048', '検証の支払条件', '{"type":"end_of_next_month"}'::jsonb);

  -- 置いた人の違うファイル（オーナー・メンバー・管理者）
  insert into public.files (organization_id, provider, bucket, path, filename, mime_type, size_bytes, uploaded_by)
    values (org_a, 'supabase', 'documents', org_a::text || '/test048/owner.pdf', 'owner.pdf', 'application/pdf', 1, owner_a)
    returning id into owner_file;
  insert into public.files (organization_id, provider, bucket, path, filename, mime_type, size_bytes, uploaded_by)
    values (org_a, 'supabase', 'documents', org_a::text || '/test048/member.jpg', 'member.jpg', 'image/jpeg', 1, member_a)
    returning id into member_file;
  insert into public.files (organization_id, provider, bucket, path, filename, mime_type, size_bytes, uploaded_by)
    values (org_a, 'supabase', 'documents', org_a::text || '/test048/admin.jpg', 'admin.jpg', 'image/jpeg', 1, admin_a)
    returning id into admin_file;
  -- 管理者の経費の領収書
  insert into public.receipts (organization_id, expense_id, file_id, created_by)
    values (org_a, admin_expense, admin_file, admin_a);
  -- オーナーが作った請求書（承認待ち）と、その PDF
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_a);
  r := app.save_invoice(null, partner_a, current_date, current_date + 30, '検証（オーナーが作成）', null,
         '[{"name":"作業","quantity":1,"unit_price":2000,"tax_rate":10}]'::jsonb);
  owner_inv := (r->>'invoice_id')::uuid;
  perform set_config('role', 'postgres', true);
  update public.invoices set pdf_file_id = owner_file where id = owner_inv;
  total_invoices := total_invoices + 1;
  insert into public.ai_reviews (organization_id, target_type, target_id, provider, model, extracted)
    values (org_a, 'received_invoice', gen_random_uuid(), 'test', 'test', '{}'::jsonb);

  perform set_config('role', 'authenticated', true);

  -- ── 1. 役職の無いメンバー: 何も見えない・作れない ─────────────────
  perform auth.set_test_user(member_a);
  perform pg_temp.assert(not app.has_capability(org_a, 'invoice.create'), 'メンバーの既定に「請求書を作る」は無い');
  perform pg_temp.assert(not app.has_capability(org_a, 'received_invoice.create'), 'メンバーの既定に「受け取った請求書を登録する」は無い');
  perform pg_temp.assert(app.has_capability(org_a, 'expense.create') and app.has_capability(org_a, 'performance.create'),
    'メンバーは経費の申請と実績の登録はできる');
  select count(*) into seen from public.invoices where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには請求書が見えない（自分が作った分も、作る権限が無ければ見えない）');
  select count(*) into seen from public.invoice_items where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには請求書の明細が見えない');
  select count(*) into seen from public.invoice_payments where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには入金が見えない');
  select count(*) into seen from public.partners where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには取引先が見えない');
  select count(*) into seen from public.payment_terms where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには支払条件が見えない');
  select count(*) into seen from public.received_invoices where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには受け取った請求書が見えない');
  select count(*) into seen from public.ai_reviews where organization_id = org_a;
  perform pg_temp.assert(seen = 0, 'メンバーには AI の読み取り記録が見えない');
  r := app.save_invoice(null, partner_a, current_date, current_date + 30, '検証', null,
         '[{"name":"作業","quantity":1,"unit_price":1000,"tax_rate":10}]'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'insufficient_role', 'メンバーは請求書を作れない（関数の判定）');
  -- 実績のクライアントは名前だけ取れる
  select count(*) into seen from app.list_performance_clients(org_a);
  perform pg_temp.assert(seen = total_partners, '実績のクライアント（取引先の名前）はメンバーも取れる');

  -- ファイル: 自分が置いたものだけ
  perform pg_temp.assert(exists (select 1 from public.files where id = member_file), '自分が置いたファイルは見える');
  perform pg_temp.assert(not exists (select 1 from public.files where id = owner_file), 'オーナーの請求書の PDF は見えない');
  perform pg_temp.assert(not exists (select 1 from public.files where id = admin_file), 'ほかの人の領収書のファイルは見えない');
  select count(*) into seen from public.receipts where file_id = admin_file;
  perform pg_temp.assert(seen = 0, 'ほかの人の経費の領収書は見えない');

  -- 他人のファイルを自分の領収書に付けて読む、はできない
  blocked := false;
  begin
    insert into public.receipts (organization_id, expense_id, file_id, created_by)
      values (org_a, 'a3000000-0000-4000-8000-000000000001', owner_file, member_a);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他人が置いたファイルは領収書に付けられない');
  insert into public.receipts (organization_id, expense_id, file_id, created_by)
    values (org_a, 'a3000000-0000-4000-8000-000000000001', member_file, member_a);
  perform pg_temp.assert(exists (select 1 from public.receipts where file_id = member_file), '自分で置いたファイルは自分の経費に付けられる');

  -- ── 2. オーナー・全員分を見る人 ──────────────────────────────
  perform auth.set_test_user(owner_a);
  select count(*) into seen from public.invoices where organization_id = org_a;
  perform pg_temp.assert(seen = total_invoices, 'オーナーには請求書がすべて見える');
  select count(*) into seen from public.partners where organization_id = org_a;
  perform pg_temp.assert(seen >= total_partners, 'オーナーには取引先が見える');
  perform pg_temp.assert(exists (select 1 from public.payment_terms where code = 'test048'), 'オーナーには支払条件が見える');
  perform pg_temp.assert(exists (select 1 from public.files where id = owner_file), 'オーナーには請求書の PDF が見える');
  perform pg_temp.assert(exists (select 1 from public.files where id = admin_file), 'オーナーには領収書のファイルが見える（経費が見えるため）');
  perform pg_temp.assert(exists (select 1 from public.files where id = member_file), 'オーナーにはメンバーの領収書のファイルが見える');
  select count(*) into seen from public.ai_reviews where organization_id = org_a;
  perform pg_temp.assert(seen >= 1, 'オーナーには AI の読み取り記録が見える');

  perform auth.set_test_user(viewer_a);
  select count(*) into seen from public.invoices where organization_id = org_a;
  perform pg_temp.assert(seen = total_invoices, '請求書の全員分を見る人（閲覧のみ）にはすべて見える');
  perform pg_temp.assert(exists (select 1 from public.files where id = owner_file), '請求書が見える人には請求書の PDF も見える');

  -- ── 3. 「請求書を作る」だけの役職: 自分が作った分だけ ─────────────────
  perform auth.set_test_user(owner_a);
  insert into public.organization_roles (organization_id, name, capabilities)
    values (org_a, '検証: 請求書を作る', array['invoice.create', 'received_invoice.create']) returning id into role_id;
  update public.organization_members set custom_role_id = role_id where id = member_a_id;

  perform auth.set_test_user(member_a);
  select count(*) into seen from public.partners where organization_id = org_a;
  perform pg_temp.assert(seen = total_partners, '請求書を作る人には取引先が見える（請求先を選ぶため）');
  -- 020 で、このメンバーは役職を付けて請求書を作っている。数を覚えておく
  select count(*) into seen from public.invoices where organization_id = org_a;
  perform pg_temp.assert(seen = (select count(*) from public.invoices where organization_id = org_a and created_by = member_a),
    '作る人には、自分が作った請求書だけが見える');
  r := app.save_invoice(null, partner_a, current_date, current_date + 30, '検証（048）', null,
         '[{"name":"作業","quantity":1,"unit_price":1000,"tax_rate":10}]'::jsonb);
  perform pg_temp.assert((r->>'ok')::boolean, '役職で「請求書を作る」を付けると作れる');
  member_inv := (r->>'invoice_id')::uuid;
  perform pg_temp.assert(exists (select 1 from public.invoices where id = member_inv), '作った請求書は見える');
  perform pg_temp.assert(not exists (select 1 from public.invoices where id = owner_inv), 'ほかの人（オーナー）の請求書は見えない');
  perform pg_temp.assert(not exists (select 1 from public.files where id = owner_file), 'ほかの人の請求書の PDF は見えない');

  -- ほかの人が作った承認待ちの請求書は、番号を知っていても直せない
  r := app.save_invoice(owner_inv, partner_a, current_date, current_date + 30, 'すり替え', null,
         '[{"name":"作業","quantity":1,"unit_price":1,"tax_rate":10}]'::jsonb);
  perform pg_temp.assert(r->>'reason' = 'invoice_not_found', 'ほかの人の請求書は直せない（関数の判定）');
  seen := 0;
  begin
    update public.invoices set subject = 'すり替え' where id = owner_inv;
    get diagnostics seen = row_count;
  exception when insufficient_privilege then seen := 0;
  end;
  perform pg_temp.assert(seen = 0, 'ほかの人の請求書は書き換えられない');

  -- 受け取った請求書: 自分が登録した分だけ
  insert into public.received_invoices (organization_id, issuer_name_raw, amount, status, source, file_id)
    values (org_a, '検証の発行元', 1000, 'unconfirmed', 'upload', member_file)
    returning id into recv;
  perform pg_temp.assert(recv is not null, '登録する人は、自分で置いたファイルで受け取った請求書を登録できる');
  blocked := false;
  begin
    insert into public.received_invoices (organization_id, issuer_name_raw, amount, status, source, file_id)
      values (org_a, '検証の発行元', 1000, 'unconfirmed', 'upload', owner_file);
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '他人が置いたファイルでは受け取った請求書を登録できない');

  perform auth.set_test_user(admin_a);
  select count(*) into seen from public.received_invoices where id = recv;
  perform pg_temp.assert(seen = 1, '確認する人（管理者）には、ほかの人が登録した受け取った請求書も見える');
  perform pg_temp.assert(exists (select 1 from public.files where id = member_file),
    '受け取った請求書が見える人には、そのファイルも見える');

  -- ── 後片付け ────────────────────────────────────────────
  perform set_config('role', 'postgres', true);
  update public.organization_members set custom_role_id = null where id = member_a_id;
  delete from public.organization_roles where id = role_id;
  delete from public.received_invoices where id = recv;
  delete from public.receipts where file_id in (member_file, admin_file);
  update public.invoices set pdf_file_id = null where pdf_file_id = owner_file;
  delete from public.invoice_items where invoice_id in (member_inv, owner_inv);
  delete from public.invoices where id in (member_inv, owner_inv);
  delete from public.files where id in (owner_file, member_file, admin_file);
  delete from public.payment_terms where organization_id = org_a and code = 'test048';
  delete from public.ai_reviews where organization_id = org_a and provider = 'test';
end;
$$;

\echo ' 請求書・取引先・添付ファイルの見える範囲（048）に合格しました'
