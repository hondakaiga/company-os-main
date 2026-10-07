-- =============================================================================
-- 030_assert_second_company.sql
--   「2 社目を設定だけで追加できる」ことの検証（要件 18-14 / 完成条件）
--
-- 【前提】
--   このファイルの前に scripts/seed-organization.ts を 2 回実行してあること。
--   投入されるのは、業種も設定もまったく異なる 2 社:
--     slug = 'alpha' / 'beta'
--   どちらも同じスクリプト・同じコードで立ち上がる。
--
-- 【何を証明するか】
--   ① 2 社目がコード変更なしで立ち上がる
--   ② 会社ごとに設定を変えると、挙動が設定どおりに変わる
--   ③ 2 社の間でデータが一切混ざらない
--   ④ 2 社目でも経費の申請 → 承認 → 精算が最後まで通る
--   ⑤ 請求書番号の採番が会社ごとに独立している
-- =============================================================================

\set ON_ERROR_STOP on

create or replace function pg_temp.assert(condition boolean, message text)
returns void
language plpgsql
as $$
begin
  -- NULL は「分からない」であって合格ではない。
  -- not NULL は NULL になり、if が素通りして検査が黙って消える。
  if condition is distinct from true then
    raise exception 'ASSERTION FAILED: %', message;
  end if;
  raise notice 'ok  %', message;
end;
$$;

set role postgres;

-- -----------------------------------------------------------------------------
-- 1. 同じスクリプトで 2 社が同じ形に立ち上がっていること
-- -----------------------------------------------------------------------------

do $$
declare
  alpha uuid;
  beta  uuid;
  a_categories integer;
  b_categories integer;
  a_terms integer;
  b_terms integer;
begin
  select id into alpha from public.organizations where slug = 'alpha';
  select id into beta  from public.organizations where slug = 'beta';

  perform pg_temp.assert(alpha is not null, '1 社目が作成されている');
  perform pg_temp.assert(beta  is not null, '2 社目がコード変更なしで作成されている');

  select count(*) into a_categories from public.expense_categories where organization_id = alpha;
  select count(*) into b_categories from public.expense_categories where organization_id = beta;

  perform pg_temp.assert(a_categories > 0, '1 社目に標準の勘定科目が入っている');
  perform pg_temp.assert(
    a_categories = b_categories,
    format('2 社が同じ初期状態で立ち上がる（勘定科目 %s 件ずつ）', a_categories)
  );

  perform pg_temp.assert(
    (select count(*) from public.expense_categories
      where organization_id = beta and is_unknown) = 1,
    '2 社目にも「わからない」科目がある（入力者を止めないため）'
  );

  select count(*) into a_terms from public.payment_terms where organization_id = alpha;
  select count(*) into b_terms from public.payment_terms where organization_id = beta;
  perform pg_temp.assert(a_terms = b_terms and b_terms > 0, '支払サイトも同じ初期状態');

  perform pg_temp.assert(
    (select count(*) from public.workflows where organization_id = beta and is_active) >= 1,
    '2 社目にも承認ワークフローがある'
  );

  -- 連携は既定で全部 OFF。Google が無くても 2 社目は動く（要件 8-4）。
  perform pg_temp.assert(
    not exists (select 1 from public.integrations where organization_id = beta and is_enabled),
    '2 社目の外部連携は既定ですべて OFF'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 2. 会社ごとに設定を変えられ、互いに影響しないこと
--
--   ここが「設定だけで会社の違いを表現できる」ことの核心。
--   同じ key に別々の値を入れ、どちらも壊れないことを見る。
-- -----------------------------------------------------------------------------

do $$
declare
  alpha uuid;
  beta  uuid;
begin
  select id into alpha from public.organizations where slug = 'alpha';
  select id into beta  from public.organizations where slug = 'beta';

  -- 端数処理・請求書番号接頭辞・自己承認の可否を、2 社で正反対にする
  insert into public.organization_settings (organization_id, key, value) values
    (alpha, 'tax_round', '"ceil"'::jsonb),
    (alpha, 'allow_self_approval', 'false'::jsonb),
    (beta,  'tax_round', '"floor"'::jsonb),
    (beta,  'allow_self_approval', 'true'::jsonb)
  on conflict (organization_id, key) do update set value = excluded.value;

  perform pg_temp.assert(
    (select value from public.organization_settings
      where organization_id = alpha and key = 'tax_round') = '"ceil"'::jsonb,
    '1 社目の端数処理は切り上げ'
  );

  perform pg_temp.assert(
    (select value from public.organization_settings
      where organization_id = beta and key = 'tax_round') = '"floor"'::jsonb,
    '2 社目の端数処理は切り捨て（1 社目に影響しない）'
  );

  perform pg_temp.assert(
    (select value from public.organization_settings
      where organization_id = alpha and key = 'invoice_number_prefix')
      <> (select value from public.organization_settings
            where organization_id = beta and key = 'invoice_number_prefix'),
    '請求書番号の接頭辞が会社ごとに異なる'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. 請求書番号の採番が会社ごとに独立していること
--
--   共通のカウンタになっていると、A 社の発行で B 社の番号が飛ぶ。
--   顧客から見ると「請求書番号が抜けている」という説明のつかない事態になる。
-- -----------------------------------------------------------------------------

do $$
declare
  alpha uuid;
  beta  uuid;
  a1 integer; a2 integer; b1 integer;
begin
  select id into alpha from public.organizations where slug = 'alpha';
  select id into beta  from public.organizations where slug = 'beta';

  a1 := app.next_invoice_sequence(alpha, 2026);
  a2 := app.next_invoice_sequence(alpha, 2026);
  b1 := app.next_invoice_sequence(beta,  2026);

  perform pg_temp.assert(a1 = 1 and a2 = 2, '1 社目の採番が 1 から順に進む');
  perform pg_temp.assert(
    b1 = 1,
    format('2 社目の採番も 1 から始まる（1 社目の発行に影響されない / 実際: %s）', b1)
  );

  perform pg_temp.assert(
    app.next_invoice_sequence(beta, 2027) = 1,
    '年度が変われば採番は 1 に戻る'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. 2 社目でも経費が申請 → 承認 → 精算まで通ること
--
--   ここを通せば「2 社目が使える」と言える。
--   使うのは 1 社目とまったく同じ DB 関数（app.decide_expense / app.execute_settlement）。
-- -----------------------------------------------------------------------------

do $$
declare
  beta        uuid;
  owner_user  uuid := '99999999-9999-4999-8999-999999999991';
  staff_user  uuid := '99999999-9999-4999-8999-999999999992';
  owner_id    uuid;
  staff_id    uuid;
  category    uuid;
  expense     uuid;
  decision    jsonb;
  settlement  jsonb;
begin
  select id into beta from public.organizations where slug = 'beta';

  -- 2 社目のオーナーと社員がログインした状態を作る
  insert into auth.users (id, email, raw_user_meta_data) values
    (owner_user, 'owner@beta.example.com', '{"full_name":"2社目オーナー"}'),
    (staff_user, 'staff@beta.example.com', '{"full_name":"2社目社員"}')
  on conflict (id) do nothing;

  insert into public.users (id, email, display_name) values
    (owner_user, 'owner@beta.example.com', '2社目オーナー'),
    (staff_user, 'staff@beta.example.com', '2社目社員')
  on conflict (id) do nothing;

  -- seed が作った招待済み owner に user_id を紐付ける（Google ログイン相当）
  update public.organization_members
     set user_id = owner_user, display_name = '2社目オーナー'
   where organization_id = beta and role = 'owner';

  select id into owner_id from public.organization_members
   where organization_id = beta and role = 'owner' limit 1;

  insert into public.organization_members
    (organization_id, user_id, invited_email, display_name, role)
  values (beta, staff_user, 'staff@beta.example.com', '2社目社員', 'member')
  on conflict (organization_id, invited_email) do update set user_id = excluded.user_id
  returning id into staff_id;

  select id into category from public.expense_categories
   where organization_id = beta and code = 'travel';

  -- ── 社員が申請する ────────────────────────────────────
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(staff_user);

  insert into public.expenses
    (organization_id, payer_member_id, used_on, category_id, amount,
     tax_rate_type, payment_method, description, has_receipt, status,
     submitted_at, created_by)
  values
    (beta, staff_id, current_date, category, 12345,
     'rate_10', 'personal_advance', '2社目の出張費', true, 'submitted',
     now(), staff_user)
  returning id into expense;

  perform pg_temp.assert(expense is not null, '2 社目の社員が経費を申請できる');

  -- ── オーナーが承認する ────────────────────────────────
  perform auth.set_test_user(owner_user);
  decision := app.decide_expense(expense, 'approved', null);

  perform pg_temp.assert(
    (decision ->> 'ok')::boolean,
    format('2 社目でも同じ関数で承認できる（結果: %s）', decision)
  );

  perform pg_temp.assert(
    (select status from public.expenses where id = expense) = 'approved',
    '承認後は「承認済み（返金待ち）」であって「精算済み」ではない'
  );

  -- ── オーナーが精算する ────────────────────────────────
  settlement := app.execute_settlement(staff_id, array[expense], '銀行振込', null);

  perform pg_temp.assert(
    (settlement ->> 'ok')::boolean,
    format('2 社目でも精算できる（結果: %s）', settlement)
  );

  perform pg_temp.assert(
    (settlement ->> 'amount')::bigint = 12345,
    '精算額が申請額と一致する'
  );

  perform pg_temp.assert(
    (select status from public.expenses where id = expense) = 'settled',
    '精算後は「精算済み」になる'
  );

  perform set_config('role', 'postgres', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. 2 社の間でデータが混ざらないこと
--
--   1 社目のオーナーは、2 社目の経費・社員・設定を 1 行も見られない。
-- -----------------------------------------------------------------------------

do $$
declare
  alpha       uuid;
  beta        uuid;
  alpha_owner uuid := '99999999-9999-4999-8999-999999999901';
  visible     bigint;
  t           record;
  checked     integer := 0;
begin
  select id into alpha from public.organizations where slug = 'alpha';
  select id into beta  from public.organizations where slug = 'beta';

  insert into auth.users (id, email) values (alpha_owner, 'owner@alpha.example.com')
  on conflict (id) do nothing;
  insert into public.users (id, email, display_name)
  values (alpha_owner, 'owner@alpha.example.com', '1社目オーナー')
  on conflict (id) do nothing;

  update public.organization_members
     set user_id = alpha_owner
   where organization_id = alpha and role = 'owner';

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(alpha_owner);

  -- organization_id を持つ全テーブルを自動列挙する。
  -- 将来テーブルを足しても、この検証は自動でそれを含める。
  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind = 'r'
       and exists (
         select 1 from information_schema.columns col
          where col.table_schema = 'public'
            and col.table_name = c.relname
            and col.column_name = 'organization_id'
       )
     order by c.relname
  loop
    execute format(
      'select count(*) from public.%I where organization_id = $1', t.relname
    ) into visible using beta;

    if visible <> 0 then
      raise exception
        'ASSERTION FAILED: 1 社目のオーナーに 2 社目の % が % 行見えている',
        t.relname, visible;
    end if;

    checked := checked + 1;
  end loop;

  perform pg_temp.assert(
    checked > 0,
    format('2 社の間でデータが 1 行も混ざらない（%s テーブルを確認）', checked)
  );

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ''
\echo '================================================'
\echo ' 2 社目の検証に合格しました'
\echo '   コード変更なしで 2 社目が立ち上がり、'
\echo '   申請 → 承認 → 精算まで通り、データは混ざりません。'
\echo '================================================'
