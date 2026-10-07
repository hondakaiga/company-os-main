-- =============================================================================
-- 040_assert_acceptance.sql
--   Phase 1 完成条件 14 項目のうち、DB で検証できるものを機械的に確認する。
--
-- 【前提】
--   030_assert_second_company.sql の後に実行する。
--   'alpha' / 'beta' の 2 社と、2 社目の申請 → 承認 → 精算の実績が入っている。
--
-- 【ここで検証しない項目】
--   3  Google ログイン        … 実際の Google アカウントが必要
--   4  領収書のアップロード    … 実ファイルと Storage / Drive が必要
--   5  AI による抽出          … API キーと課金が必要
--   12 Drive 連携の ON/OFF    … 実際の共有ドライブが必要
--   13 Sheets 連携の ON/OFF   … 実際のスプレッドシートが必要
--   これらは docs/acceptance.md の手順で人が確認する。
--   ただし「連携が OFF でも全機能が動く」ことは、このファイル全体が
--   連携なしで通ることによって示される。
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
-- 条件 1 / 2 / 14
-- -----------------------------------------------------------------------------

do $$
declare
  org_count integer;
begin
  raise notice '--- 条件 1: organization を登録できる ---';

  select count(*) into org_count from public.organizations;
  perform pg_temp.assert(org_count >= 2, format('組織を登録できる（%s 社）', org_count));

  perform pg_temp.assert(
    (select count(*) from public.organizations where slug = 'beta') = 1,
    '条件 14: 2 社目をコード変更なしで追加できる'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 条件 6 / 7 / 8 / 11: 申請 → 承認 → 精算 → 履歴
--
--   030 が 2 社目で実際に通した経路の結果を確認する。
-- -----------------------------------------------------------------------------

do $$
declare
  beta         uuid;
  settled      integer;
  approvals    integer;
  settlements  integer;
  items        integer;
begin
  raise notice '--- 条件 6-8, 11: 申請 → 承認 → 精算 → 履歴 ---';

  select id into beta from public.organizations where slug = 'beta';

  select count(*) into settled
    from public.expenses
   where organization_id = beta and status = 'settled';
  perform pg_temp.assert(settled >= 1, '条件 6: 個人立替を申請できる（精算済みまで到達）');

  select count(*) into approvals
    from public.approvals a
   where a.organization_id = beta
     and a.target_type = 'expense'
     and a.action = 'approved';
  perform pg_temp.assert(approvals >= 1, '条件 7: 管理者が承認できる（承認履歴が残る）');

  select count(*) into settlements from public.settlements where organization_id = beta;
  perform pg_temp.assert(settlements >= 1, '条件 8: 承認済み経費を社員単位で一括精算できる');

  select count(*) into items from public.settlement_items where organization_id = beta;
  perform pg_temp.assert(
    items >= 1,
    format('条件 11: 精算履歴を追跡できる（明細 %s 件が精算と経費を結ぶ）', items)
  );

  -- 追跡できるとは「誰が・いつ・いくら・どの経費を」まで辿れること
  perform pg_temp.assert(
    not exists (
      select 1 from public.settlements
       where organization_id = beta and (settled_by is null or settled_at is null)
    ),
    '精算には必ず実行者と日時が記録される'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 条件 9 / 10: 未精算額の可視化
--
--   承認済みだが未返金の金額が、管理者にも本人にも見えること。
--   これが本モジュールの中心価値（要件 5-1）。
-- -----------------------------------------------------------------------------

do $$
declare
  beta        uuid;
  owner_user  uuid;
  owner_id    uuid;
  staff_user  uuid;
  staff_id    uuid;
  category    uuid;
  admin_view  bigint;
  self_view   bigint;
  other_view  bigint;
  settled_amount bigint;
begin
  raise notice '--- 条件 9-10: 未精算額の可視化 ---';

  select id into beta from public.organizations where slug = 'beta';

  select m.user_id, m.id into staff_user, staff_id
    from public.organization_members m
   where m.organization_id = beta and m.role = 'member' limit 1;

  select m.user_id, m.id into owner_user, owner_id
    from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' limit 1;

  select id into category from public.expense_categories
   where organization_id = beta and code = 'travel';

  -- 承認済み・未精算の経費を 1 件作る（精算はしない）
  insert into public.expenses
    (organization_id, payer_member_id, used_on, category_id, amount,
     tax_rate_type, payment_method, description, has_receipt, status,
     submitted_at, approved_at, approved_by, created_by)
  values
    (beta, staff_id, current_date, category, 8800,
     'rate_10', 'personal_advance', '未精算の立替', true, 'approved',
     now(), now(), owner_id, staff_user);

  -- 管理者（owner）から見た社員別の未精算額
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  select unsettled_amount into admin_view
    from public.v_unsettled_by_member
   where organization_id = beta and member_id = staff_id;

  perform pg_temp.assert(
    admin_view = 8800,
    format('条件 9: 管理者が未精算額をリアルタイムに確認できる（%s 円）', admin_view)
  );

  -- 本人から見た自分の未精算額
  perform auth.set_test_user(staff_user);

  select unsettled_amount into self_view
    from public.v_unsettled_by_member
   where organization_id = beta and member_id = staff_id;

  perform pg_temp.assert(
    self_view = 8800,
    format('条件 10: 社員本人も自分の未精算額を確認できる（%s 円）', self_view)
  );

  -- 精算済みの分は未精算額に含まれない（承認済みと精算済みの分離）。
  -- この社員には 030 で精算済みにした 12,345 円もある。
  -- 合算されているなら 21,145 円になるはずなので、8,800 円であることが分離の証拠。
  select coalesce(sum(amount), 0) into settled_amount
    from public.expenses
   where organization_id = beta and payer_member_id = staff_id and status = 'settled';

  perform pg_temp.assert(
    settled_amount > 0 and self_view = 8800,
    format(
      '精算済み %s 円は未精算額に含まれない（approved と settled の分離 / 未精算は %s 円）',
      settled_amount, self_view
    )
  );

  -- 1 社目の社員の未精算額は、2 社目からは見えない
  perform auth.set_test_user(owner_user);
  select coalesce(sum(unsettled_amount), 0) into other_view
    from public.v_unsettled_by_member
   where organization_id <> beta;

  perform pg_temp.assert(
    other_view = 0,
    '条件 2: 他組織の未精算額は 1 円も見えない'
  );

  perform set_config('role', 'postgres', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- 条件 12 / 13 の前提: 連携は行が無くても OFF として扱えること
--
--   ON/OFF そのものは実際の Google が要るため確認できないが、
--   「OFF が既定であり、OFF のまま全機能が動く」ことはここまでで示されている。
-- -----------------------------------------------------------------------------

do $$
declare
  beta uuid;
begin
  raise notice '--- 条件 12-13: 連携の ON/OFF（DB 側の前提）---';

  select id into beta from public.organizations where slug = 'beta';

  perform pg_temp.assert(
    not exists (select 1 from public.integrations where organization_id = beta and is_enabled),
    '連携がすべて OFF のまま、上のすべてが通っている'
  );

  -- ON にできること自体は行の更新で確認する（実際の疎通は画面から行う）
  update public.integrations
     set is_enabled = true, config = '{"root_folder_id":"dummy-folder-id"}'::jsonb
   where organization_id = beta and provider = 'google_drive';

  perform pg_temp.assert(
    (select is_enabled from public.integrations
      where organization_id = beta and provider = 'google_drive'),
    '条件 12: Google Drive 連携を会社ごとに ON にできる'
  );

  update public.integrations
     set is_enabled = false, config = '{}'::jsonb
   where organization_id = beta and provider = 'google_drive';

  perform pg_temp.assert(
    not (select is_enabled from public.integrations
          where organization_id = beta and provider = 'google_drive'),
    '条件 12: OFF に戻せる（戻しても業務データは変わらない）'
  );

  perform pg_temp.assert(
    exists (select 1 from public.integrations
             where organization_id = beta and provider = 'google_sheets'),
    '条件 13: Google Sheets 連携の設定枠が会社ごとにある'
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 設定の保存: 未設定（null）を保存できる
--
--   会社設定の画面で空欄のまま保存すると null が送られる。
--   導入直後の会社は必ず空欄から始まるため、ここが通らないと
--   最初の設定変更で全顧客が止まる。
--   実際に value 列の not null 制約で止まった（014_settings_nullable.sql）。
-- -----------------------------------------------------------------------------

\echo ''
do $$
declare
  alpha uuid := (select id from public.organizations where slug = 'alpha');
begin
  raise notice '--- 設定: 未設定（null）を保存できる ---';

  insert into public.organization_settings (organization_id, key, value)
  values (alpha, 'invoice_registration_number', null)
  on conflict (organization_id, key) do update set value = excluded.value;

  perform pg_temp.assert(
    exists (
      select 1 from public.organization_settings
       where organization_id = alpha
         and key = 'invoice_registration_number'
         and value is null
    ),
    '空欄の設定を「未設定」として保存できる（not null で弾かれない）'
  );

  -- 未設定にしたあと、値を入れ直せること
  update public.organization_settings
     set value = to_jsonb('T1234567890123'::text)
   where organization_id = alpha and key = 'invoice_registration_number';

  perform pg_temp.assert(
    (select value #>> '{}' from public.organization_settings
      where organization_id = alpha and key = 'invoice_registration_number')
      = 'T1234567890123',
    '未設定に戻したあとでも値を入れ直せる'
  );

  -- 自己承認の判定が null でも壊れないこと（012_expense_approval.sql の coalesce）
  insert into public.organization_settings (organization_id, key, value)
  values (alpha, 'allow_self_approval', null)
  on conflict (organization_id, key) do update set value = excluded.value;

  perform pg_temp.assert(
    coalesce(
      (select (value #>> '{}')::boolean from public.organization_settings
        where organization_id = alpha and key = 'allow_self_approval'),
      false
    ) = false,
    '設定が null でも自己承認の判定は「禁止」に倒れる'
  );
end;
$$;

\echo ''
\echo '================================================'
\echo ' 完成条件のうち DB で検証できる項目に合格しました'
\echo '   1, 2, 6, 7, 8, 9, 10, 11, 14'
\echo '   残る 3, 4, 5, 12, 13 は docs/acceptance.md の手順で確認します。'
\echo '================================================'
