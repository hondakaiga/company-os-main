-- =============================================================================
-- 020_assert_rls.sql
--   RLS の組織分離を全テーブルで検証する。
--
-- 【このテストが Company OS の生命線】
--   要件 19-1「RLS の設定漏れ: 1 テーブルでも漏れると他組織のデータが見える」への回答。
--   organization_id を持つ全テーブルを自動列挙し、他組織の行が 1 行でも見えたら失敗する。
--   新しいテーブルを追加しても、このテストは自動でそれを対象に含める。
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

-- -----------------------------------------------------------------------------
-- 1. 他組織の行が 1 行も見えないこと（organization_id を持つ全テーブル）
-- -----------------------------------------------------------------------------

do $$
declare
  t record;
  leaked bigint;
  checked integer := 0;
begin
  -- A 社の owner（自組織では最も強い権限）として検証する。
  -- 最も強い権限で漏れないなら、弱い権限でも漏れない。
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');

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
      'select count(*) from public.%I where organization_id = %L',
      t.relname, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    ) into leaked;

    if leaked > 0 then
      raise exception 'RLS LEAK: A社ユーザーが % テーブルで B社の行を % 件参照できました', t.relname, leaked;
    end if;

    checked := checked + 1;
  end loop;

  raise notice 'ok  組織分離: % テーブルで他組織の行が 0 件', checked;
  perform set_config('role', 'postgres', true);
end
$$;

-- -----------------------------------------------------------------------------
-- 2. どこにも所属しないユーザーは何も見えないこと（要件 4-1）
-- -----------------------------------------------------------------------------

do $$
declare
  t record;
  visible bigint;
  checked integer := 0;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('33333333-3333-4333-8333-333333333331');

  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and c.relname <> 'users'   -- users は自分自身のプロフィールが見える
       and exists (
         select 1 from information_schema.columns col
          where col.table_schema = 'public' and col.table_name = c.relname
            and col.column_name = 'organization_id'
       )
     order by c.relname
  loop
    execute format('select count(*) from public.%I', t.relname) into visible;
    if visible > 0 then
      raise exception '未登録ユーザーが % テーブルで % 件参照できました', t.relname, visible;
    end if;
    checked := checked + 1;
  end loop;

  raise notice 'ok  未登録ユーザー: % テーブルで 0 件', checked;
  perform set_config('role', 'postgres', true);
end
$$;

-- -----------------------------------------------------------------------------
-- 3. 自組織のデータは見えること（分離しすぎていないこと）
-- -----------------------------------------------------------------------------

do $$
declare
  own_expenses bigint;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');

  select count(*) into own_expenses from public.expenses;
  perform pg_temp.assert(own_expenses = 3, format('A社ownerはA社の経費3件を参照できる（実際: %s）', own_expenses));

  perform set_config('role', 'postgres', true);
end
$$;

-- -----------------------------------------------------------------------------
-- 4. member は自分の経費のみ、viewer は全件（要件 4-3）
-- -----------------------------------------------------------------------------

do $$
declare
  n bigint;
begin
  perform set_config('role', 'authenticated', true);

  -- member: 自分が立て替えた 2 件のみ
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  select count(*) into n from public.expenses;
  perform pg_temp.assert(n = 2, format('memberは自分の経費のみ参照できる（実際: %s件）', n));

  -- viewer: 閲覧専用ロールなので全件
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114');
  select count(*) into n from public.expenses;
  perform pg_temp.assert(n = 3, format('viewerは全件を参照できる（実際: %s件）', n));

  perform set_config('role', 'postgres', true);
end
$$;

-- -----------------------------------------------------------------------------
-- 5. 監査ログは admin 以上のみ閲覧でき、更新・削除できないこと
-- -----------------------------------------------------------------------------

do $$
declare
  n bigint;
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- member
  select count(*) into n from public.audit_logs;
  perform pg_temp.assert(n = 0, 'memberは監査ログを参照できない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- admin
  select count(*) into n from public.audit_logs;
  perform pg_temp.assert(n = 1, format('adminは自組織の監査ログのみ参照できる（実際: %s件）', n));

  perform set_config('role', 'postgres', true);

  -- 追記のみ: 最強権限でも更新・削除できない
  begin
    update public.audit_logs set action = 'tampered';
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '監査ログは更新できない（postgres 権限でも拒否される）');

  blocked := false;
  begin
    delete from public.audit_logs;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '監査ログは削除できない（postgres 権限でも拒否される）');
end
$$;

-- -----------------------------------------------------------------------------
-- 6. 精算の不変性と、精算対象の条件（要件 5-3 / 5-5）
-- -----------------------------------------------------------------------------

do $$
declare
  blocked boolean := false;
  settlement uuid := 'a4000000-0000-4000-8000-000000000001';
begin
  -- 正常系: A社社員の承認済み個人立替 2 件をまとめて精算する
  insert into public.settlements (id, organization_id, member_id, amount, settled_by)
  values (settlement, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'a0000000-0000-4000-8000-000000000003', 36280,
          'a0000000-0000-4000-8000-000000000002');

  insert into public.settlement_items (organization_id, settlement_id, expense_id, amount) values
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', settlement, 'a3000000-0000-4000-8000-000000000001', 14280),
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', settlement, 'a3000000-0000-4000-8000-000000000002', 22000);

  perform pg_temp.assert(true, '承認済みの個人立替を社員単位でまとめて精算できる');

  -- 法人カードの経費は精算できない
  blocked := false;
  begin
    insert into public.settlement_items (organization_id, settlement_id, expense_id, amount)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', settlement, 'a3000000-0000-4000-8000-000000000003', 5000);
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '法人カードの経費は精算対象にできない');

  -- 精算済みの経費は精算に追加できない（二重精算の防止）
  --   ステータスで守る。UNIQUE 制約に頼ると、取消後の再精算ができなくなる
  --   （migration 013 参照）。
  update public.expenses set status = 'settled', settlement_id = settlement
   where id = 'a3000000-0000-4000-8000-000000000001';

  blocked := false;
  begin
    insert into public.settlement_items (organization_id, settlement_id, expense_id, amount)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', settlement, 'a3000000-0000-4000-8000-000000000001', 14280);
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '精算済みの経費を再度精算に追加できない');

  update public.expenses set status = 'approved', settlement_id = null
   where id = 'a3000000-0000-4000-8000-000000000001';

  -- 他組織の経費を混ぜられない
  blocked := false;
  begin
    insert into public.settlement_items (organization_id, settlement_id, expense_id, amount)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', settlement, 'b3000000-0000-4000-8000-000000000001', 9800);
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '他組織の経費を精算に混ぜられない');

  -- 精算レコードは更新・削除できない
  blocked := false;
  begin
    update public.settlements set amount = 1 where id = settlement;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '精算レコードは更新できない');

  blocked := false;
  begin
    delete from public.settlements where id = settlement;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '精算レコードは削除できない');

  -- 取消は逆仕訳レコードで表現する
  insert into public.settlements (organization_id, member_id, amount, settled_by, reversal_of_settlement_id)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003',
          -36280, 'a0000000-0000-4000-8000-000000000002', settlement);
  perform pg_temp.assert(true, '精算の取消を逆仕訳レコードで表現できる');
end
$$;

-- -----------------------------------------------------------------------------
-- 7. 請求書番号の採番（重複しない・欠番を作らない）
-- -----------------------------------------------------------------------------

do $$
declare
  a1 integer; a2 integer; a3 integer; b1 integer;
begin
  a1 := app.next_invoice_sequence('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2026);
  a2 := app.next_invoice_sequence('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2026);
  a3 := app.next_invoice_sequence('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2026);
  b1 := app.next_invoice_sequence('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 2026);

  perform pg_temp.assert(a1 = 1 and a2 = 2 and a3 = 3, '連番が 1 ずつ増える');
  perform pg_temp.assert(b1 = 1, '組織ごとに連番が独立している');
  perform pg_temp.assert(
    app.next_invoice_sequence('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2027) = 1,
    '年ごとに連番がリセットされる'
  );
end
$$;

-- -----------------------------------------------------------------------------
-- 8. 送信済み請求書の不変性（要件 6-1 絶対要件 3）
-- -----------------------------------------------------------------------------

do $$
declare
  blocked boolean := false;
  inv uuid := 'a5000000-0000-4000-8000-000000000001';
begin
  insert into public.invoices
    (id, organization_id, invoice_number, sequence_number, issue_year, partner_id, bill_to_snapshot,
     issue_date, due_date, subject, status, total, tax_round, approved_by, approved_at, sent_at)
  values
    (inv, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'OrgA-2026-0001', 1, 2026,
     'a2000000-0000-4000-8000-000000000001', '{"companyName":"A社の取引先"}'::jsonb,
     '2026-08-27', '2026-09-30', '8月分業務委託', 'sent', 330000, 'ceil',
     'a0000000-0000-4000-8000-000000000002', now(), now());

  begin
    update public.invoices set total = 1 where id = inv;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済み請求書の金額を変更できない');

  blocked := false;
  begin
    update public.invoices set status = 'draft' where id = inv;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済み請求書のステータスを戻せない');

  -- 番号の重複を許さない
  blocked := false;
  begin
    insert into public.invoices
      (organization_id, invoice_number, sequence_number, issue_year, partner_id, bill_to_snapshot,
       issue_date, due_date, subject, tax_round)
    values
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'OrgA-2026-0001', 99, 2026,
       'a2000000-0000-4000-8000-000000000001', '{}'::jsonb, '2026-08-27', '2026-09-30', '重複', 'ceil');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '同じ請求書番号を二重に発行できない');

  -- 承認なしの予約送信を作れない（要件 6-1 絶対要件 2）
  blocked := false;
  begin
    insert into public.invoices
      (organization_id, invoice_number, sequence_number, issue_year, partner_id, bill_to_snapshot,
       issue_date, due_date, subject, status, scheduled_at, tax_round)
    values
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'OrgA-2026-0002', 2, 2026,
       'a2000000-0000-4000-8000-000000000001', '{}'::jsonb, '2026-08-27', '2026-09-30',
       '未承認の予約', 'scheduled', now() + interval '1 day', 'ceil');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '承認していない請求書を予約送信状態にできない');
end
$$;

-- -----------------------------------------------------------------------------
-- 9. 電子帳簿保存法の検索ビューが 3 項目で引けること（要件 11-1）
-- -----------------------------------------------------------------------------

do $$
declare
  n bigint;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');

  -- 取引年月日で引ける
  select count(*) into n from public.v_ebook_documents
   where transaction_date between '2026-08-01' and '2026-08-02';
  perform pg_temp.assert(n = 2, format('取引年月日で検索できる（実際: %s件）', n));

  -- 取引金額で引ける
  select count(*) into n from public.v_ebook_documents
   where amount between 14000 and 23000;
  perform pg_temp.assert(n = 2, format('取引金額で検索できる（実際: %s件）', n));

  -- 取引先で引ける
  select count(*) into n from public.v_ebook_documents
   where partner_name = 'A社の取引先';
  perform pg_temp.assert(n = 1, format('取引先で検索できる（実際: %s件）', n));

  -- 3 項目の組み合わせ検索
  select count(*) into n from public.v_ebook_documents
   where transaction_date between '2026-08-01' and '2026-08-31'
     and amount = 14280
     and partner_name is null;
  perform pg_temp.assert(n = 1, format('3 項目を組み合わせて検索できる（実際: %s件）', n));

  select count(*) into n from public.v_ebook_documents
   where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.assert(n = 0, '検索ビューでも他組織の文書は見えない');

  select count(*) into n from public.v_ebook_documents;
  perform pg_temp.assert(n = 4, format('A社の文書（経費3 + 送信済み請求書1）が引ける（実際: %s件）', n));

  perform set_config('role', 'postgres', true);
end
$$;

-- -----------------------------------------------------------------------------
-- 10. 未精算額の集計（要件 5-6）
-- -----------------------------------------------------------------------------

do $$
declare
  amount bigint;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- admin

  select unsettled_amount into amount
    from public.v_unsettled_by_member
   where member_id = 'a0000000-0000-4000-8000-000000000003';

  -- 経費 2 件は精算済みステータスへ更新していないため、まだ未精算として集計される。
  -- （精算処理は Server Action がステータス更新まで 1 トランザクションで行う）
  perform pg_temp.assert(amount = 36280, format('社員別の未精算額が集計される（実際: %s）', amount));

  perform set_config('role', 'postgres', true);
end
$$;


-- -----------------------------------------------------------------------------
-- 11. 書き込み権限（要件 4-3 の表）
--
--   読み取りの分離だけでなく、「誰が変更できるか」も検証する。
--   ここが緩いと、一般社員が会社設定や自分のロールを書き換えられてしまう。
-- -----------------------------------------------------------------------------

do $$
declare
  changed integer;
begin
  perform set_config('role', 'authenticated', true);

  -- member は会社設定を変更できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  update public.organization_settings set value = '"floor"'::jsonb
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and key = 'tax_round';
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, 'memberは会社設定を変更できない');

  -- admin も会社設定を変更できない（組織設定は owner のみ）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  update public.organization_settings set value = '"floor"'::jsonb
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and key = 'tax_round';
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, 'adminは会社設定を変更できない');

  -- owner は変更できる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  update public.organization_settings set value = '"floor"'::jsonb
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and key = 'tax_round';
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 1, 'ownerは会社設定を変更できる');

  -- 元に戻す
  update public.organization_settings set value = '"ceil"'::jsonb
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and key = 'tax_round';

  perform set_config('role', 'postgres', true);
end
$$;

do $$
declare
  changed integer;
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);

  -- member は自分のロールを昇格できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  update public.organization_members set role = 'owner'
   where id = 'a0000000-0000-4000-8000-000000000003';
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, 'memberは自分のロールを昇格できない');

  -- admin もメンバーのロールを変更できない（メンバー管理は owner のみ）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  update public.organization_members set role = 'admin'
   where id = 'a0000000-0000-4000-8000-000000000003';
  get diagnostics changed = row_count;
  perform pg_temp.assert(changed = 0, 'adminはメンバーのロールを変更できない');

  -- member はマスタを追加できない（member に戻してから確認する）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  begin
    insert into public.expense_categories (organization_id, code, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'sneaky', '勝手に追加');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'memberは勘定科目を追加できない');

  -- admin はマスタを追加できる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  insert into public.expense_categories (organization_id, code, name)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'supplies', '消耗品費');
  perform pg_temp.assert(true, 'adminは勘定科目を追加できる');

  -- admin が他組織へ書き込もうとしても弾かれる
  blocked := false;
  begin
    insert into public.expense_categories (organization_id, code, name)
    values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'invade', '他社へ書き込み');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '他組織へマスタを追加できない');

  perform set_config('role', 'postgres', true);
end
$$;

do $$
declare
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- admin

  -- 監査ログはアプリ（service_role）経由でのみ記録する。
  -- authenticated から直接書けると、操作していない記録を残せてしまう。
  begin
    insert into public.audit_logs (organization_id, actor_user_id, action, target_type)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            '11111111-1111-4111-8111-111111111112', 'fake.action', 'expense');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'クライアントから監査ログを直接書き込めない');

  -- 経費の物理削除ができない（電子帳簿保存法）
  blocked := false;
  begin
    delete from public.expenses where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '経費を物理削除できない');

  perform set_config('role', 'postgres', true);
end
$$;


-- -----------------------------------------------------------------------------
-- 12. 経費申請の制約（要件 5-3）
--
--   画面側でも同じ判定をしているが、DB でも拒否できることを確認する。
--   画面のバグや API の直叩きで不整合なデータが入らないようにするため。
-- -----------------------------------------------------------------------------

do $$
declare
  blocked boolean := false;
begin
  -- 「その他」の立替者は個人立替にできない（振込先を特定できないため）
  begin
    insert into public.expenses
      (organization_id, payer_name_other, used_on, category_id, amount, tax_rate_type,
       payment_method, description, has_receipt, status)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '取引先の田中さん', '2026-08-10',
            'a1000000-0000-4000-8000-000000000001', 3000, 'rate_10',
            'personal_advance', 'その他立替の個人立替', true, 'draft');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '「その他」の立替者を個人立替にできない');

  -- 「その他」の立替者でも法人カードなら記帳できる
  insert into public.expenses
    (organization_id, payer_name_other, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '取引先の田中さん', '2026-08-10',
          'a1000000-0000-4000-8000-000000000001', 3000, 'rate_10',
          'corporate_card', 'その他立替の法人カード', true, 'draft');
  perform pg_temp.assert(true, '「その他」の立替者でも法人カードなら記帳できる');

  -- 立替者を両方指定できない
  blocked := false;
  begin
    insert into public.expenses
      (organization_id, payer_member_id, payer_name_other, used_on, category_id, amount,
       tax_rate_type, payment_method, description, has_receipt, status)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a0000000-0000-4000-8000-000000000003', '山田', '2026-08-10',
            'a1000000-0000-4000-8000-000000000001', 3000, 'rate_10',
            'corporate_card', '両方指定', true, 'draft');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '立替者をメンバーと「その他」の両方に指定できない');

  -- 立替者を指定しないこともできない
  blocked := false;
  begin
    insert into public.expenses
      (organization_id, used_on, category_id, amount, tax_rate_type,
       payment_method, description, has_receipt, status)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-08-10',
            'a1000000-0000-4000-8000-000000000001', 3000, 'rate_10',
            'corporate_card', '立替者なし', true, 'draft');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '立替者を指定しない経費は作れない');

  -- 金額は正の数のみ
  blocked := false;
  begin
    insert into public.expenses
      (organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
       payment_method, description, has_receipt, status)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a0000000-0000-4000-8000-000000000003', '2026-08-10',
            'a1000000-0000-4000-8000-000000000001', 0, 'rate_10',
            'personal_advance', '金額ゼロ', true, 'draft');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '金額 0 円の経費は作れない');

  -- 税率「不明」と勘定科目「わからない」は受け入れる（入力者を止めない）
  insert into public.expenses
    (organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          'a0000000-0000-4000-8000-000000000003', '2026-08-10',
          'a1000000-0000-4000-8000-000000000002', 3000, 'unknown',
          'personal_advance', '税率も科目も不明', false, 'submitted');
  perform pg_temp.assert(true, '税率「不明」・科目「わからない」・領収書なしでも申請できる');

  -- 精算済みでないのに settlement_id を持てない
  blocked := false;
  begin
    insert into public.expenses
      (organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
       payment_method, description, has_receipt, status, settlement_id)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a0000000-0000-4000-8000-000000000003', '2026-08-10',
            'a1000000-0000-4000-8000-000000000001', 3000, 'rate_10',
            'personal_advance', '不整合', true, 'draft',
            'a4000000-0000-4000-8000-000000000001');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '精算済みでない経費が精算レコードを参照できない');
end
$$;


-- -----------------------------------------------------------------------------
-- 13. 経費の承認（要件 4-3 / 5-4）
--
--   承認はステータス更新と履歴記録の 2 つを伴う。片方だけ成功する状態を
--   作らないため DB 関数にまとめている。その関数の判定を検証する。
-- -----------------------------------------------------------------------------

do $$
declare
  result jsonb;
  target uuid := 'a6000000-0000-4000-8000-000000000001';
  history integer;
begin
  -- 検証用に、A社社員の申請済み経費を作る
  insert into public.expenses
    (id, organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status, submitted_at, created_by)
  values
    (target, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
     'a0000000-0000-4000-8000-000000000003', '2026-08-20',
     'a1000000-0000-4000-8000-000000000001', 8800, 'rate_10',
     'personal_advance', '承認テスト用', true, 'submitted', now(),
     '11111111-1111-4111-8111-111111111113');

  perform set_config('role', 'authenticated', true);

  -- member は承認できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'insufficient_role',
    'memberは経費を承認できない'
  );

  -- viewer も承認できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114');
  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'insufficient_role',
    'viewerは経費を承認できない'
  );

  -- 他組織の管理者は対象を見つけられない
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'not_a_member',
    '他組織の管理者は承認できない'
  );

  -- 差戻しにはコメントが必須
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  result := app.decide_expense(target, 'returned', '   ');
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'comment_required',
    '差戻しにはコメントが必須'
  );

  -- admin は承認できる
  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert((result->>'ok')::boolean, 'adminは経費を承認できる');

  perform set_config('role', 'postgres', true);

  -- ステータスと承認者が記録されている
  perform pg_temp.assert(
    exists (
      select 1 from public.expenses
       where id = target and status = 'approved'
         and approved_by = 'a0000000-0000-4000-8000-000000000002'
         and approved_at is not null
    ),
    '承認によりステータスと承認者が記録される'
  );

  -- 承認履歴が 1 件だけ残っている
  select count(*) into history
    from public.approvals
   where target_type = 'expense' and target_id = target;
  perform pg_temp.assert(history = 1, format('承認履歴が記録される（実際: %s件）', history));

  -- 二重承認はできない（同時実行で後から来たほうが弾かれることに相当）
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'not_pending',
    '承認済みの経費を再度承認できない'
  );

  -- 履歴が増えていないこと
  perform set_config('role', 'postgres', true);
  select count(*) into history
    from public.approvals
   where target_type = 'expense' and target_id = target;
  perform pg_temp.assert(history = 1, '弾かれた承認は履歴を増やさない');
end
$$;

-- 自己承認の禁止と、会社設定による許可
do $$
declare
  result jsonb;
  target uuid := 'a6000000-0000-4000-8000-000000000002';
begin
  -- A社adminが自分で立て替えた経費を作る
  insert into public.expenses
    (id, organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status, submitted_at, created_by)
  values
    (target, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
     'a0000000-0000-4000-8000-000000000002', '2026-08-21',
     'a1000000-0000-4000-8000-000000000001', 5500, 'rate_10',
     'personal_advance', '自己承認テスト用', true, 'submitted', now(),
     '11111111-1111-4111-8111-111111111112');

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'self_approval',
    '立替者本人は自分の経費を承認できない'
  );

  -- 別の管理者なら承認できる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');
  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert((result->>'ok')::boolean, '別の管理者なら承認できる');

  perform set_config('role', 'postgres', true);
end
$$;

do $$
declare
  result jsonb;
  target uuid := 'a6000000-0000-4000-8000-000000000003';
begin
  -- 会社設定で自己承認を許可した場合
  insert into public.organization_settings (organization_id, key, value)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'allow_self_approval', 'true'::jsonb)
  on conflict (organization_id, key) do update set value = 'true'::jsonb;

  insert into public.expenses
    (id, organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status, submitted_at, created_by)
  values
    (target, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
     'a0000000-0000-4000-8000-000000000002', '2026-08-22',
     'a1000000-0000-4000-8000-000000000001', 3300, 'rate_10',
     'personal_advance', '自己承認許可テスト用', true, 'submitted', now(),
     '11111111-1111-4111-8111-111111111112');

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  result := app.decide_expense(target, 'approved', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean,
    '会社設定で許可すれば自己承認できる（オーナーが1人の組織向け）'
  );

  perform set_config('role', 'postgres', true);

  -- 元に戻す
  update public.organization_settings set value = 'false'::jsonb
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
     and key = 'allow_self_approval';
end
$$;

-- 差戻しと再申請
do $$
declare
  result jsonb;
  target uuid := 'a6000000-0000-4000-8000-000000000004';
  saved_comment text;
begin
  insert into public.expenses
    (id, organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status, submitted_at, created_by)
  values
    (target, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
     'a0000000-0000-4000-8000-000000000003', '2026-08-23',
     'a1000000-0000-4000-8000-000000000001', 2200, 'rate_10',
     'personal_advance', '差戻しテスト用', true, 'submitted', now(),
     '11111111-1111-4111-8111-111111111113');

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  result := app.decide_expense(target, 'returned', '領収書が不鮮明です。撮り直してください。');
  perform pg_temp.assert((result->>'ok')::boolean, 'コメント付きなら差戻しできる');

  perform set_config('role', 'postgres', true);

  select comment into saved_comment
    from public.approvals
   where target_id = target and action = 'returned';
  perform pg_temp.assert(
    saved_comment = '領収書が不鮮明です。撮り直してください。',
    '差戻しコメントが履歴に残る'
  );

  perform pg_temp.assert(
    exists (select 1 from public.expenses where id = target and status = 'returned'
            and approved_by is null),
    '差戻しでは承認者が記録されない'
  );

  -- 却下も同様に動く
  update public.expenses set status = 'submitted' where id = target;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  result := app.decide_expense(target, 'rejected', '私的な支出のため');
  perform pg_temp.assert((result->>'ok')::boolean, '却下できる');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    exists (select 1 from public.expenses where id = target and status = 'rejected'),
    '却下でステータスが変わる'
  );
end
$$;


-- -----------------------------------------------------------------------------
-- 14. 精算の実行と取消（要件 5-5）
--
--   本モジュールの中心価値。approved を settled に変える処理が正確であること。
-- -----------------------------------------------------------------------------

do $$
declare
  result   jsonb;
  member_a uuid := 'a0000000-0000-4000-8000-000000000003';
  e1 uuid := 'a7000000-0000-4000-8000-000000000001';
  e2 uuid := 'a7000000-0000-4000-8000-000000000002';
  card uuid := 'a7000000-0000-4000-8000-000000000003';
  settlement uuid;
  n bigint;
  before_total bigint;
begin
  -- 前段のテストの影響を受けないよう、精算前の未精算額を記録しておく
  select coalesce(sum(unsettled_amount), 0) into before_total
    from public.v_unsettled_by_member
   where member_id = 'a0000000-0000-4000-8000-000000000003';

  -- 承認済みの個人立替 2 件と、法人カード 1 件を用意する
  insert into public.expenses
    (id, organization_id, payer_member_id, used_on, category_id, amount, tax_rate_type,
     payment_method, description, has_receipt, status, submitted_at, approved_by, approved_at)
  values
    (e1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', member_a, '2026-08-25',
     'a1000000-0000-4000-8000-000000000001', 12000, 'rate_10',
     'personal_advance', '精算対象1', true, 'approved', now(),
     'a0000000-0000-4000-8000-000000000002', now()),
    (e2, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', member_a, '2026-08-26',
     'a1000000-0000-4000-8000-000000000001', 8000, 'rate_10',
     'personal_advance', '精算対象2', true, 'approved', now(),
     'a0000000-0000-4000-8000-000000000002', now()),
    (card, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', member_a, '2026-08-27',
     'a1000000-0000-4000-8000-000000000001', 5000, 'rate_10',
     'corporate_card', '法人カード', true, 'approved', now(),
     'a0000000-0000-4000-8000-000000000002', now());

  perform set_config('role', 'authenticated', true);

  -- member は精算できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := app.execute_settlement(member_a, array[e1, e2], 'bank_transfer', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'insufficient_role',
    'memberは精算を実行できない'
  );

  -- 法人カードを混ぜると弾かれる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  result := app.execute_settlement(member_a, array[e1, card], 'bank_transfer', null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'not_settleable',
    '法人カードの経費を精算に混ぜられない'
  );

  -- 他組織の経費を混ぜると弾かれる
  result := app.execute_settlement(member_a, array[e1, 'b3000000-0000-4000-8000-000000000001'], null, null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false
      and result->>'reason' in ('cross_organization', 'different_payer'),
    '他組織の経費を精算に混ぜられない'
  );

  -- 別の社員の経費を混ぜると弾かれる
  result := app.execute_settlement(
    'a0000000-0000-4000-8000-000000000002', array[e1], null, null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'different_payer',
    '別の社員の経費を精算に混ぜられない'
  );

  -- 正常系: 社員単位でまとめて精算する
  result := app.execute_settlement(member_a, array[e1, e2], 'bank_transfer', '8月分');
  perform pg_temp.assert((result->>'ok')::boolean, '承認済みの個人立替をまとめて精算できる');
  perform pg_temp.assert(
    (result->>'amount')::bigint = 20000,
    format('精算額が合計される（実際: %s）', result->>'amount')
  );
  perform pg_temp.assert((result->>'expense_count')::int = 2, '精算対象の件数が記録される');

  settlement := (result->>'settlement_id')::uuid;

  -- 二重精算はできない
  result := app.execute_settlement(member_a, array[e1], null, null);
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'not_approved',
    '精算済みの経費を再度精算できない'
  );

  perform set_config('role', 'postgres', true);

  -- 経費が精算済みになり、精算レコードを参照している
  select count(*) into n
    from public.expenses
   where id in (e1, e2) and status = 'settled' and settlement_id = settlement;
  perform pg_temp.assert(n = 2, '対象の経費が精算済みになる');

  -- 未精算額から、精算した分だけが消えている。
  -- 追加した 20000 円が加算され、精算で同額が引かれるため、元の額に戻る。
  select coalesce(sum(unsettled_amount), 0) into n
    from public.v_unsettled_by_member
   where member_id = member_a;
  perform pg_temp.assert(
    n = before_total,
    format('精算した分だけが未精算額から消える（精算前: %s / 精算後: %s）', before_total, n)
  );
end
$$;

-- 精算の取消
do $$
declare
  result     jsonb;
  member_a   uuid := 'a0000000-0000-4000-8000-000000000003';
  settlement uuid;
  n bigint;
begin
  select id into settlement
    from public.settlements
   where member_id = member_a and amount = 20000 and reversal_of_settlement_id is null
   limit 1;

  perform set_config('role', 'authenticated', true);

  -- member は取り消せない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := app.reverse_settlement(settlement, '誤った振込先');
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'insufficient_role',
    'memberは精算を取り消せない'
  );

  -- admin は取り消せる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  result := app.reverse_settlement(settlement, '誤った振込先のため');
  perform pg_temp.assert((result->>'ok')::boolean, 'adminは精算を取り消せる');
  perform pg_temp.assert(
    (result->>'restored_expense_count')::int = 2,
    '取消で対象の経費が戻る'
  );

  -- 二重取消はできない
  result := app.reverse_settlement(settlement, 'もう一度');
  perform pg_temp.assert(
    (result->>'ok')::boolean = false and result->>'reason' = 'already_reversed',
    '同じ精算を二度取り消せない'
  );

  perform set_config('role', 'postgres', true);

  -- 元の精算レコードは残っている（書き換えていない）
  perform pg_temp.assert(
    exists (select 1 from public.settlements where id = settlement and amount = 20000),
    '取消しても元の精算レコードは残る'
  );

  -- 逆仕訳レコードが負の金額で追加されている
  perform pg_temp.assert(
    exists (
      select 1 from public.settlements
       where reversal_of_settlement_id = settlement and amount = -20000
    ),
    '取消は負の金額の逆仕訳で表現される'
  );

  -- 経費が未精算に戻っている
  select count(*) into n
    from public.expenses
   where settlement_id is null and status = 'approved'
     and id in ('a7000000-0000-4000-8000-000000000001', 'a7000000-0000-4000-8000-000000000002');
  perform pg_temp.assert(n = 2, '取消で経費が未精算に戻る');
end
$$;

-- 取消したあと、精算し直せること
do $$
declare
  result   jsonb;
  member_a uuid := 'a0000000-0000-4000-8000-000000000003';
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  result := app.execute_settlement(
    member_a,
    array['a7000000-0000-4000-8000-000000000001'::uuid,
          'a7000000-0000-4000-8000-000000000002'::uuid],
    'bank_transfer', '振込先を訂正して再精算');

  perform pg_temp.assert(
    (result->>'ok')::boolean,
    '取消した経費を正しい内容で精算し直せる'
  );

  perform set_config('role', 'postgres', true);
end
$$;

-- -----------------------------------------------------------------------------
-- 振込先口座（複数登録・請求書ごとの選択・論理削除）
--
-- 【ここで守りたいこと】
--   請求書に印字した振込先は、取引の記録そのものである。
--   口座を後から編集・削除しても、過去の請求書の振込先が変わってはならない。
-- -----------------------------------------------------------------------------

-- 登録は admin 以上。member は登録できない。
do $$
declare
  org_a    uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  blocked  boolean := false;
begin
  perform set_config('role', 'authenticated', true);

  -- member は口座を登録できない（マスタ管理と同じ扱い）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  begin
    insert into public.bank_accounts
      (organization_id, label, bank_name, bank_branch, account_type, account_number, account_holder)
    values (org_a, '社員が勝手に作った口座', 'X銀行', '本店', 'ordinary', '1234567', 'ホゲ');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'memberは振込先口座を登録できない');

  -- admin は登録できる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  insert into public.bank_accounts
    (id, organization_id, label, bank_name, bank_branch, account_type,
     account_number, account_holder, is_default, sort_order)
  values
    ('a8000000-0000-4000-8000-000000000001', org_a, 'メイン口座',
     'あ銀行', '一番支店', 'ordinary', '1111111', 'カ）エーシヤ', true, 0),
    ('a8000000-0000-4000-8000-000000000002', org_a, '売上入金用',
     'い銀行', '二番支店', 'checking', '2222222', 'カ）エーシヤ', false, 1);

  perform pg_temp.assert(
    (select count(*) from public.bank_accounts where organization_id = org_a) = 2,
    'adminは振込先口座を複数登録できる'
  );

  perform set_config('role', 'postgres', true);
end
$$;

-- 口座番号は数字だけ。既定は組織に 1 つだけ。
do $$
declare
  org_a   uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  blocked boolean;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  blocked := false;
  begin
    insert into public.bank_accounts
      (organization_id, label, bank_name, bank_branch, account_type, account_number, account_holder)
    values (org_a, 'ハイフン入り', 'う銀行', '三番支店', 'ordinary', '123-4567', 'カ）エーシヤ');
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '口座番号に数字以外が混ざると登録できない');

  blocked := false;
  begin
    insert into public.bank_accounts
      (organization_id, label, bank_name, bank_branch, account_type, account_number, account_holder, is_default)
    values (org_a, '二つ目の既定', 'え銀行', '四番支店', 'ordinary', '3333333', 'カ）エーシヤ', true);
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '既定の口座は組織に1つしか置けない');

  -- 種別は普通・当座のみ
  blocked := false;
  begin
    insert into public.bank_accounts
      (organization_id, label, bank_name, bank_branch, account_type, account_number, account_holder)
    values (org_a, '貯蓄預金', 'お銀行', '五番支店', 'savings', '4444444', 'カ）エーシヤ');
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '口座種別は普通・当座だけ');

  perform set_config('role', 'postgres', true);
end
$$;

-- 既定の切り替え
do $$
declare
  result jsonb;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  result := app.set_default_bank_account('a8000000-0000-4000-8000-000000000002');
  perform pg_temp.assert((result->>'ok')::boolean, '既定の口座を切り替えられる');
  perform pg_temp.assert(
    (select is_default from public.bank_accounts where id = 'a8000000-0000-4000-8000-000000000002')
    and not (select is_default from public.bank_accounts where id = 'a8000000-0000-4000-8000-000000000001'),
    '切り替え後、既定はちょうど1つ'
  );

  -- 元に戻す（以降の請求書テストは「メイン口座」を既定として進める）
  result := app.set_default_bank_account('a8000000-0000-4000-8000-000000000001');
  perform pg_temp.assert((result->>'ok')::boolean, '既定を元の口座に戻せる');

  -- member は切り替えられない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := app.set_default_bank_account('a8000000-0000-4000-8000-000000000002');
  perform pg_temp.assert(
    not (result->>'ok')::boolean and result->>'reason' = 'insufficient_role',
    'memberは既定の口座を切り替えられない'
  );

  perform set_config('role', 'postgres', true);
end
$$;

-- 048 から、標準のメンバーは請求書を作れない。ここからの請求書の検証では、A 社のメンバーに
-- 「請求書を作る」役職を付けて試す（最後に外す）
do $$
declare
  role_id uuid;
begin
  insert into public.organization_roles (organization_id, name, capabilities)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '検証: 請求書担当',
            array['expense.create', 'performance.create', 'invoice.create', 'received_invoice.create'])
    returning id into role_id;
  update public.organization_members set custom_role_id = role_id
   where id = 'a0000000-0000-4000-8000-000000000003';
end
$$;

-- 請求書は、指定が無ければ既定の口座を凍結する
do $$
declare
  result jsonb;
  inv_id uuid;
  snap   jsonb;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');

  result := app.save_invoice(
    null, 'a2000000-0000-4000-8000-000000000001', '2026-09-30', '2026-10-31',
    '口座テスト（既定）', null,
    '[{"name":"作業","quantity":1,"unit_price":10000,"tax_rate":10}]'::jsonb);
  perform pg_temp.assert((result->>'ok')::boolean, '振込先を指定しなくても請求書を作れる');

  inv_id := (result->>'invoice_id')::uuid;
  select bank_snapshot into snap from public.invoices where id = inv_id;

  perform pg_temp.assert(snap->>'bank_name' = 'あ銀行', '指定が無いときは既定の口座が入る');
  perform pg_temp.assert(snap->>'account_number' = '1111111', '口座番号も凍結される');
  perform pg_temp.assert(
    (select bank_account_id from public.invoices where id = inv_id)
      = 'a8000000-0000-4000-8000-000000000001',
    'どの口座を選んだかも残る'
  );

  -- 件名だけ直したときに振込先が既定へ戻らないこと
  result := app.save_invoice(
    inv_id, 'a2000000-0000-4000-8000-000000000001', '2026-09-30', '2026-10-31',
    '口座テスト（件名を修正）', null,
    '[{"name":"作業","quantity":1,"unit_price":10000,"tax_rate":10}]'::jsonb);
  perform pg_temp.assert((result->>'ok')::boolean, '請求書を修正できる');
  perform pg_temp.assert(
    (select bank_snapshot->>'bank_name' from public.invoices where id = inv_id) = 'あ銀行',
    '修正しても振込先は変わらない'
  );

  perform set_config('role', 'postgres', true);
end
$$;

-- 請求書ごとに振込先を選べる／他組織の口座は選べない
do $$
declare
  result  jsonb;
  inv_id  uuid;
  org_b_account uuid;
begin
  perform set_config('role', 'authenticated', true);

  -- B 社に口座を 1 つ作る（他組織の口座を選べないことを確かめるため）
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221');
  insert into public.bank_accounts
    (id, organization_id, label, bank_name, bank_branch, account_type,
     account_number, account_holder, is_default)
  values ('b8000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          'B社の口座', 'か銀行', '本店', 'ordinary', '9999999', 'カ）ビーシヤ', true);
  org_b_account := 'b8000000-0000-4000-8000-000000000001';

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');

  result := app.save_invoice(
    null, 'a2000000-0000-4000-8000-000000000001', '2026-09-30', '2026-10-31',
    '口座テスト（選択）', null,
    '[{"name":"作業","quantity":1,"unit_price":10000,"tax_rate":10}]'::jsonb,
    'now', null, 'a8000000-0000-4000-8000-000000000002');
  perform pg_temp.assert((result->>'ok')::boolean, '請求書ごとに振込先を選べる');

  inv_id := (result->>'invoice_id')::uuid;
  perform pg_temp.assert(
    (select bank_snapshot->>'bank_name' from public.invoices where id = inv_id) = 'い銀行',
    '選んだ口座が凍結される'
  );
  perform pg_temp.assert(
    (select bank_snapshot->>'account_type' from public.invoices where id = inv_id) = 'checking',
    '当座預金も区別して残る'
  );

  -- 他組織の口座 ID を渡しても通らない
  result := app.save_invoice(
    null, 'a2000000-0000-4000-8000-000000000001', '2026-09-30', '2026-10-31',
    '口座テスト（他組織）', null,
    '[{"name":"作業","quantity":1,"unit_price":10000,"tax_rate":10}]'::jsonb,
    'now', null, org_b_account);
  perform pg_temp.assert(
    not (result->>'ok')::boolean and result->>'reason' = 'bank_account_not_found',
    '他組織の口座を振込先にはできない'
  );

  perform set_config('role', 'postgres', true);
end
$$;

-- 論理削除：最後の 1 つは消せない／消しても過去の請求書は変わらない
do $$
declare
  result jsonb;
  inv_id uuid;
begin
  perform set_config('role', 'authenticated', true);

  -- 過去の請求書（い銀行で発行したもの）を覚えておく
  select id into inv_id from public.invoices
   where subject = '口座テスト（選択）'
   order by created_at desc limit 1;

  -- member は消せない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := app.delete_bank_account('a8000000-0000-4000-8000-000000000002');
  perform pg_temp.assert(
    not (result->>'ok')::boolean and result->>'reason' = 'insufficient_role',
    'memberは振込先口座を削除できない'
  );

  -- admin は消せる。既定ではない口座を消しても既定は動かない。
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  result := app.delete_bank_account('a8000000-0000-4000-8000-000000000002');
  perform pg_temp.assert((result->>'ok')::boolean, 'adminは振込先口座を削除できる');
  perform pg_temp.assert(
    (select deleted_at is not null from public.bank_accounts
      where id = 'a8000000-0000-4000-8000-000000000002'),
    '削除は論理削除（行は残る）'
  );

  -- 消した口座で発行した請求書の振込先は、そのまま残る
  perform pg_temp.assert(
    (select bank_snapshot->>'bank_name' from public.invoices where id = inv_id) = 'い銀行',
    '口座を削除しても過去の請求書の振込先は変わらない'
  );

  -- 最後の 1 つは消せない
  result := app.delete_bank_account('a8000000-0000-4000-8000-000000000001');
  perform pg_temp.assert(
    not (result->>'ok')::boolean and result->>'reason' = 'last_account',
    '最後の1つは消せない（振込先が無くなると請求書を出せない）'
  );

  perform set_config('role', 'postgres', true);
end
$$;

-- 既定の口座を消したときは、残りのどれかが既定になる
do $$
declare
  result jsonb;
  n      integer;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');

  insert into public.bank_accounts
    (id, organization_id, label, bank_name, bank_branch, account_type,
     account_number, account_holder, is_default, sort_order)
  values ('a8000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          '予備口座', 'き銀行', '本店', 'ordinary', '5555555', 'カ）エーシヤ', false, 2);

  -- いまの既定（メイン口座）を消す
  result := app.delete_bank_account('a8000000-0000-4000-8000-000000000001');
  perform pg_temp.assert(
    (result->>'ok')::boolean and (result->>'was_default')::boolean,
    '既定の口座も（他に口座があれば）消せる'
  );

  select count(*) into n from public.bank_accounts
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
     and deleted_at is null and is_default;
  perform pg_temp.assert(n = 1, '既定を消したら残りの1つが既定になる');

  perform set_config('role', 'postgres', true);
end
$$;

-- 送信済みの請求書は振込先も書き換えられない（電子帳簿保存法）
do $$
declare
  inv_id  uuid;
  blocked boolean := false;
begin
  select id into inv_id from public.invoices where subject = '口座テスト（選択）'
   order by created_at desc limit 1;

  -- 送信済みに見立てる（トリガの検査だけを確かめたいので直接更新する。送るものには番号が要る：034）
  update public.invoices
     set invoice_number  = 'TEST-BANK-0001',
         sequence_number = 9001,
         status      = 'sent',
         approved_by = 'a0000000-0000-4000-8000-000000000002',
         approved_at = now(),
         sent_at     = now()
   where id = inv_id;

  begin
    update public.invoices
       set bank_snapshot = jsonb_build_object('bank_name', 'すり替えた銀行')
     where id = inv_id;
  exception when others then blocked := true;
  end;

  perform pg_temp.assert(blocked, '送信済みの請求書は振込先を書き換えられない');
end
$$;

-- 請求書の検証で付けた役職を外す
do $$
begin
  update public.organization_members set custom_role_id = null
   where id = 'a0000000-0000-4000-8000-000000000003';
  delete from public.organization_roles
   where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name = '検証: 請求書担当';
end
$$;

\echo ''
\echo '================================================'
\echo ' すべての RLS / 不変性チェックに合格しました'
\echo '================================================'


-- =============================================================================
-- 交通費（024）
--
-- 【ここで確かめること】
--   - 1 か月ぶんをまとめて保存でき、日付ごとに 1 行になる
--   - もう一度保存すると置き換わる（行が増えない）
--   - 金額を 0 にすると下書きの行が取り消される
--   - 申請済みの行は書き換えられない
--   - 自分の分は member も入れられ、他人の分は admin だけ
--   - 交通費は「領収書なし」で要確認にならない
--   - 他社のメンバーには入れられない
-- =============================================================================

do $$
declare
  a_owner  uuid := '11111111-1111-4111-8111-111111111111';
  a_member uuid := '11111111-1111-4111-8111-111111111113';
  b_owner  uuid := '22222222-2222-4222-8222-222222222221';
  staff    uuid := 'a0000000-0000-4000-8000-000000000003';
  admin_   uuid := 'a0000000-0000-4000-8000-000000000002';
  r   jsonb;
  cnt integer;
  e   public.expenses%rowtype;
  settlement_ uuid;
  frozen boolean;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(a_member);

  raise notice '--- 交通費: まとめて保存 ---';

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',840,'route','新宿〜町田','round_trip',true),
         jsonb_build_object('used_on','2026-11-03','amount',1200,'destination','横浜店','round_trip',true),
         jsonb_build_object('used_on','2026-11-04','amount',0)
       ), false);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false) and (r ->> 'saved')::integer = 2,
    '本人が 1 か月ぶんの交通費をまとめて保存できる');

  select count(*) into cnt from public.expenses
   where payer_member_id = staff and is_transport and deleted_at is null;
  perform pg_temp.assert(cnt = 2, '金額の無い日は行を作らない');

  select * into e from public.expenses
   where payer_member_id = staff and is_transport and used_on = '2026-11-02' and deleted_at is null;
  perform pg_temp.assert(e.status = 'draft', '既定は下書き');
  perform pg_temp.assert(e.payment_method = 'personal_advance', '個人立替として作る（精算に乗る）');
  perform pg_temp.assert(not e.has_receipt, '領収書なしで作る');
  perform pg_temp.assert(e.transport_route = '新宿〜町田' and e.transport_round_trip,
    '区間と往復が残る');

  perform pg_temp.assert(
    (select not needs_review_receipt from public.v_expense_settlement_status
      where expense_id = e.id),
    '交通費は「領収書なし」で要確認にならない');

  raise notice '--- 交通費: 置き換え ---';

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',980,'route','新宿〜町田','round_trip',true),
         jsonb_build_object('used_on','2026-11-03','amount',0)
       ), false);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false)
      and (r ->> 'saved')::integer = 1 and (r ->> 'cleared')::integer = 1,
    'もう一度保存すると、金額を直した日と取り消した日が分かれる');

  select count(*) into cnt from public.expenses
   where payer_member_id = staff and is_transport and deleted_at is null;
  perform pg_temp.assert(cnt = 1, '同じ日に行が増えない（置き換わる）');

  perform pg_temp.assert(
    (select amount from public.expenses
      where payer_member_id = staff and is_transport and used_on = '2026-11-02'
        and deleted_at is null) = 980,
    '金額が置き換わる');

  raise notice '--- 交通費: 備考（044） ---';

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',980,'route','新宿〜町田','round_trip',true,
                            'note','  終電を逃しタクシー  ')
       ), false);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false)
      and (select note from public.expenses
            where payer_member_id = staff and is_transport and used_on = '2026-11-02'
              and deleted_at is null) = '終電を逃しタクシー',
    '交通費の行に備考を入れられる（前後の空白は除く）');

  -- 実績の登録画面からの保存は note のキーを送らない。入っている備考を消さない
  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',980,'route','新宿〜町田','round_trip',true)
       ), false);
  perform pg_temp.assert(
    (select note from public.expenses
      where payer_member_id = staff and is_transport and used_on = '2026-11-02'
        and deleted_at is null) = '終電を逃しタクシー',
    'note のキーが無い保存では、備考は変わらない');

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',1500,'route','新宿〜町田','round_trip',true,
                            'note','先の行'),
         jsonb_build_object('used_on','2026-11-09','amount',980,'route','新宿〜町田','round_trip',true,
                            'note', repeat('あ', 201))
       ), false);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'note_too_long'
      and (select note from public.expenses
            where payer_member_id = staff and is_transport and used_on = '2026-11-02'
              and deleted_at is null) = '終電を逃しタクシー',
    '備考は 200 文字まで（超えた行があれば、先の行も含めて何も変えない）');

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',980,'route','新宿〜町田','round_trip',true,
                            'note','')
       ), false);
  perform pg_temp.assert(
    (select note is null from public.expenses
      where payer_member_id = staff and is_transport and used_on = '2026-11-02'
        and deleted_at is null),
    '備考を空にして保存すると消える');

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-08','amount',0,'note','金額なしの備考')
       ), false);
  perform pg_temp.assert(
    not exists (select 1 from public.expenses
                 where payer_member_id = staff and is_transport and used_on = '2026-11-08'
                   and deleted_at is null),
    '金額の無い日は、備考だけでは行を作らない');

  raise notice '--- 交通費: 申請したら触らせない ---';

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',980,'route','新宿〜町田','round_trip',true)
       ), true);
  perform pg_temp.assert((r ->> 'submitted')::boolean, '申請として保存できる');
  perform pg_temp.assert(
    (select status = 'submitted' from public.expenses
      where payer_member_id = staff and is_transport and used_on = '2026-11-02'
        and deleted_at is null),
    '申請済みになる');

  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-02','amount',1,'route','書き換え','round_trip',false)
       ), false);
  perform pg_temp.assert((r ->> 'skipped')::integer = 1, '申請済みの日は書き換えない');
  perform pg_temp.assert(
    (select amount from public.expenses
      where payer_member_id = staff and is_transport and used_on = '2026-11-02'
        and deleted_at is null) = 980,
    '申請済みの金額は変わらない');

  raise notice '--- 交通費: 権限 ---';

  r := public.save_transport_expenses(admin_, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-05','amount',500,'route','代理入力')
       ), false);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_own_record',
    'member は他人の交通費を入れられない');

  perform auth.set_test_user(a_owner);
  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-06','amount',500,'route','代理入力')
       ), false);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false),
    '管理者は他人の交通費を代理で入れられる');

  perform auth.set_test_user(b_owner);
  r := public.save_transport_expenses(staff, jsonb_build_array(
         jsonb_build_object('used_on','2026-11-07','amount',500,'route','他社')
       ), false);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_a_member',
    'B社の owner は A社のメンバーの交通費を入れられない');

  raise notice '--- 交通費: 精算済みは凍結 ---';

  perform set_config('role', 'postgres', true);
  select * into e from public.expenses
   where payer_member_id = staff and is_transport and used_on = '2026-11-06' and deleted_at is null;

  -- 精算済みにしてから、交通費の欄を書き換えようとする
  insert into public.settlements (organization_id, member_id, amount, settled_by)
  values (e.organization_id, staff, e.amount, admin_)
  returning id into settlement_;

  update public.expenses
     set status = 'settled', settlement_id = settlement_
   where id = e.id;

  frozen := false;
  begin
    update public.expenses set transport_route = 'すり替えた区間' where id = e.id;
  exception when others then frozen := true;
  end;
  perform pg_temp.assert(frozen, '精算済みの交通費は区間を書き換えられない');

  frozen := false;
  begin
    -- もとは false（往復の指定なしで作った行）なので、true へ変えようとする
    update public.expenses set transport_round_trip = true where id = e.id;
  exception when others then frozen := true;
  end;
  perform pg_temp.assert(frozen, '精算済みの交通費は往復の別を書き換えられない');

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ''
\echo '================================================'
\echo ' 交通費（024）に合格しました'
\echo '================================================'
