-- =============================================================================
-- 010_seed_two_orgs.sql
--   RLS 検証用のデータ。2 組織 × 各 4 ロールを作る。
--
-- 【この 2 組織構成が要件 18-14 の検証そのもの】
--   「2 社目をコード変更なしで追加できる」ことを、テストデータの投入だけで示す。
-- =============================================================================

set local role postgres;

-- ── auth ユーザー ────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-4111-8111-111111111111', 'owner-a@a.example.com',  '{"full_name":"A社オーナー"}'),
  ('11111111-1111-4111-8111-111111111112', 'admin-a@a.example.com',  '{"full_name":"A社管理者"}'),
  ('11111111-1111-4111-8111-111111111113', 'member-a@a.example.com', '{"full_name":"A社社員"}'),
  ('11111111-1111-4111-8111-111111111114', 'viewer-a@a.example.com', '{"full_name":"A社閲覧者"}'),
  ('22222222-2222-4222-8222-222222222221', 'owner-b@b.example.com',  '{"full_name":"B社オーナー"}'),
  ('22222222-2222-4222-8222-222222222222', 'member-b@b.example.com', '{"full_name":"B社社員"}'),
  ('33333333-3333-4333-8333-333333333331', 'outsider@x.example.com', '{"full_name":"どこにも所属しない人"}');

-- ── 組織 ────────────────────────────────────────────────────────
insert into public.organizations (id, slug, name) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'org-a', '株式会社A'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'org-b', '株式会社B');

-- ── 会社設定（会社ごとに異なる値。コードには一切書かれていない） ──
insert into public.organization_settings (organization_id, key, value) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'tax_round', '"ceil"'::jsonb),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'invoice_number_prefix', '"OrgA"'::jsonb),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'tax_round', '"round"'::jsonb),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'invoice_number_prefix', '"OrgB"'::jsonb);

-- ── メンバー ────────────────────────────────────────────────────
insert into public.organization_members (id, organization_id, user_id, invited_email, display_name, role) values
  ('a0000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'owner-a@a.example.com',  'A社オーナー', 'owner'),
  ('a0000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111112', 'admin-a@a.example.com',  'A社管理者',   'admin'),
  ('a0000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111113', 'member-a@a.example.com', 'A社社員',     'member'),
  ('a0000000-0000-4000-8000-000000000004', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111114', 'viewer-a@a.example.com', 'A社閲覧者',   'viewer'),
  ('b0000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222221', 'owner-b@b.example.com',  'B社オーナー', 'owner'),
  ('b0000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'member-b@b.example.com', 'B社社員',     'member');

-- ── マスタ ──────────────────────────────────────────────────────
insert into public.expense_categories (id, organization_id, code, name, is_unknown) values
  ('a1000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'travel',  '旅費交通費', false),
  ('a1000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'unknown', 'わからない', true),
  ('b1000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'travel',  '旅費交通費', false),
  ('b1000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'unknown', 'わからない', true);

insert into public.partners (id, organization_id, name, category) values
  ('a2000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A社の取引先', '売上'),
  ('b2000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B社の取引先', '売上');

-- ── 経費（A 社: 社員の立替 2 件、B 社: 1 件） ────────────────────
insert into public.expenses
  (id, organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
   payment_method, description, has_receipt, status, approved_by, approved_at, created_by)
values
  ('a3000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a0000000-0000-4000-8000-000000000003', '2026-08-01', 'a1000000-0000-4000-8000-000000000001',
   14280, 'rate_10', 'personal_advance', '新幹線', true, 'approved',
   'a0000000-0000-4000-8000-000000000002', now(), '11111111-1111-4111-8111-111111111113'),

  ('a3000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a0000000-0000-4000-8000-000000000003', '2026-08-02', 'a1000000-0000-4000-8000-000000000001',
   22000, 'rate_10', 'personal_advance', 'ホテル', true, 'approved',
   'a0000000-0000-4000-8000-000000000002', now(), '11111111-1111-4111-8111-111111111113'),

  ('a3000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a0000000-0000-4000-8000-000000000002', '2026-08-03', 'a1000000-0000-4000-8000-000000000001',
   5000, 'unknown', 'corporate_card', '会議費', false, 'approved',
   'a0000000-0000-4000-8000-000000000001', now(), '11111111-1111-4111-8111-111111111112'),

  ('b3000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'b0000000-0000-4000-8000-000000000002', '2026-08-01', 'b1000000-0000-4000-8000-000000000001',
   9800, 'rate_10', 'personal_advance', 'B社のタクシー', true, 'approved',
   'b0000000-0000-4000-8000-000000000001', now(), '22222222-2222-4222-8222-222222222222');

-- ── 監査ログ ────────────────────────────────────────────────────
insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111112', 'expense.approved', 'expense', 'a3000000-0000-4000-8000-000000000001'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222221', 'expense.approved', 'expense', 'b3000000-0000-4000-8000-000000000001');
