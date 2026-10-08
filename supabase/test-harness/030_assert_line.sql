-- =============================================================================
-- 030_assert_line.sql
--   LINE 連携（026_line.sql）を DB で検証する。
--
-- 【前提】
--   010_seed_two_orgs.sql の後に実行する。
--
-- 【ここで確かめること】
--   - 本人が自分の連携コードを出せる（6 桁・10 分）
--   - 正しいコードで紐付く。使ったコードは消えて再利用できない
--   - 期限切れのコードでは紐付かない
--   - 同じ LINE を別の人に紐付けると、古い紐付けが外れる（誤送信の防止）
--   - 本人は自分の行だけ、admin は全員分を読める
--   - viewer は他人の行を読めない（給与と同じく can_view_all を使っていない）
--   - 画面から line_accounts を直接書き換えられない
--   - 他組織の行には触れない
-- =============================================================================

\set ON_ERROR_STOP on

create or replace function pg_temp.assert(condition boolean, message text)
returns void
language plpgsql
as $$
begin
  -- NULL は「分からない」であって合格ではない
  if condition is distinct from true then
    raise exception 'ASSERTION FAILED: %', message;
  end if;
  raise notice 'ok  %', message;
end;
$$;

set role postgres;

-- =============================================================================
-- 1. 連携コードの発行
-- =============================================================================

do $$
declare
  result jsonb;
  code_a text;
  code_b text;
begin
  perform set_config('role', 'authenticated', true);

  -- A社 member が自分のコードを出す
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := public.issue_line_link_code('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  perform pg_temp.assert((result ->> 'ok')::boolean, '本人は自分の連携コードを出せる');

  code_a := result ->> 'code';
  perform pg_temp.assert(length(code_a) = 6, 'コードは 6 桁');
  perform pg_temp.assert(code_a ~ '^[0-9]{6}$', 'コードは数字だけ');

  -- 自分の行が 1 つだけできる
  set role postgres;
  perform pg_temp.assert(
    (select count(*) from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') = 1,
    '1 人につき 1 行');
  perform pg_temp.assert(
    (select status from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') = 'pending',
    'まだ連携していない状態になる');

  -- 出し直すとコードが変わり、行は増えない
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := public.issue_line_link_code('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  code_b := result ->> 'code';

  set role postgres;
  perform pg_temp.assert(code_a is distinct from code_b, '出し直すとコードが変わる');
  perform pg_temp.assert(
    (select count(*) from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') = 1,
    '出し直しても行は増えない');

  -- 所属していない組織のコードは出せない
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('22222222-2222-4222-8222-222222222222'); -- B社 member
  result := public.issue_line_link_code('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  perform pg_temp.assert(
    (result ->> 'ok')::boolean is false and result ->> 'reason' = 'not_a_member',
    '所属していない組織のコードは出せない');
end;
$$;

set role postgres;

-- =============================================================================
-- 2. 紐付け
-- =============================================================================

do $$
declare
  code   text;
  result jsonb;
begin
  select link_code into code from public.line_accounts
   where member_id = 'a0000000-0000-4000-8000-000000000003';

  -- 間違ったコードでは紐付かない
  result := app.link_line_account('000000', 'Udummy0000000000000000000000000');
  perform pg_temp.assert(
    (result ->> 'ok')::boolean is false,
    '知らないコードでは紐付かない');

  -- 正しいコードで紐付く
  result := app.link_line_account(code, 'Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1', 'ユーザーA');
  perform pg_temp.assert((result ->> 'ok')::boolean, '正しいコードで紐付く');
  perform pg_temp.assert(
    result ->> 'member_id' = 'a0000000-0000-4000-8000-000000000003',
    '紐付いた相手が分かる');

  perform pg_temp.assert(
    (select status from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') = 'linked',
    '状態が linked になる');
  perform pg_temp.assert(
    (select line_user_id from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003')
      = 'Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1',
    'LINE のユーザー ID が入る');

  -- 使ったコードは消える
  perform pg_temp.assert(
    (select link_code from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') is null,
    '使ったコードはその場で消える');

  result := app.link_line_account(code, 'Ubbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2');
  perform pg_temp.assert(
    (result ->> 'ok')::boolean is false,
    '同じコードは 2 回使えない');
end;
$$;

set role postgres;

-- =============================================================================
-- 3. 期限切れ
-- =============================================================================

do $$
declare
  result jsonb;
begin
  insert into public.line_accounts (organization_id, member_id, status, link_code, link_code_expires_at)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000004',
          'pending', '999999', now() - interval '1 minute');

  result := app.link_line_account('999999', 'Ucccccccccccccccccccccccccccccc3');
  perform pg_temp.assert(
    (result ->> 'ok')::boolean is false and result ->> 'reason' = 'code_expired',
    '期限切れのコードでは紐付かない');
  perform pg_temp.assert(
    (select status from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000004') = 'pending',
    '期限切れでは状態が変わらない');
end;
$$;

set role postgres;

-- =============================================================================
-- 4. 同じ LINE を別の人に紐付けたら、古い方を外す
--
--   端末の持ち主が変わったときに、古い紐付けが残っていると
--   前の持ち主宛の通知が新しい持ち主に届く。これは事故になる。
-- =============================================================================

do $$
declare
  code   text;
  result jsonb;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  result := public.issue_line_link_code('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  code := result ->> 'code';

  set role postgres;
  -- member がすでに使っている LINE ID で、admin を紐付ける
  result := app.link_line_account(code, 'Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1');
  perform pg_temp.assert((result ->> 'ok')::boolean, '同じ LINE で別の人を紐付けられる');

  perform pg_temp.assert(
    (select status from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') = 'unlinked',
    '古い紐付けは外れる');
  perform pg_temp.assert(
    (select line_user_id from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') is null,
    '古い行から LINE のユーザー ID が消える');
  perform pg_temp.assert(
    (select count(*) from public.line_accounts
      where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        and line_user_id = 'Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1') = 1,
    '同じ LINE ID を持つ行は 1 つだけ');
end;
$$;

set role postgres;

-- =============================================================================
-- 5. ブロック
-- =============================================================================

do $$
begin
  perform app.mark_line_blocked('Uaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1');
  perform pg_temp.assert(
    (select status from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000002') = 'blocked',
    'ブロックされたことを記録できる');
end;
$$;

set role postgres;

-- =============================================================================
-- 6. 閲覧の線引き
--
--   給与明細と同じく、ここでは can_view_all を使わない。
--   閲覧専用（viewer）に全員分を見せる理由がない。
-- =============================================================================

do $$
declare
  visible integer;
begin
  perform set_config('role', 'authenticated', true);

  -- 本人は自分の行だけ
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  select count(*) into visible from public.line_accounts;
  perform pg_temp.assert(visible = 1, 'member には自分の行だけが見える');

  -- viewer は他人の行を見られない（自分の行はまだ無い）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114'); -- A社 viewer
  select count(*) into visible from public.line_accounts
   where member_id <> 'a0000000-0000-4000-8000-000000000004';
  perform pg_temp.assert(visible = 0, 'viewer には他人の行が見えない');

  -- admin は全員分
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  select count(*) into visible from public.line_accounts;
  perform pg_temp.assert(visible >= 3, 'admin には全員分が見える');

  -- B社からは A社の行が 1 件も見えない
  perform auth.set_test_user('22222222-2222-4222-8222-222222222221'); -- B社 owner
  select count(*) into visible from public.line_accounts;
  perform pg_temp.assert(visible = 0, 'B社からは A社の連携が見えない');
end;
$$;

set role postgres;

-- =============================================================================
-- 7. 画面から直接書き換えられない
-- =============================================================================

do $$
declare
  blocked boolean := false;
  before_status app.line_account_status;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin

  begin
    insert into public.line_accounts (organization_id, member_id, status, line_user_id)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a0000000-0000-4000-8000-000000000001', 'linked', 'Uzzzz');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'admin でも line_accounts に直接 INSERT できない');

  -- UPDATE は権限が無いので、例外ではなく「変わらない」ことで確かめる
  set role postgres;
  select status into before_status from public.line_accounts
   where member_id = 'a0000000-0000-4000-8000-000000000003';

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  blocked := false;
  begin
    update public.line_accounts set status = 'linked'
     where member_id = 'a0000000-0000-4000-8000-000000000003';
  exception when others then
    blocked := true;
  end;

  set role postgres;
  perform pg_temp.assert(
    blocked or (select status from public.line_accounts
                 where member_id = 'a0000000-0000-4000-8000-000000000003') = before_status,
    'admin でも line_accounts を直接書き換えられない');
end;
$$;

set role postgres;

-- =============================================================================
-- 8. 解除
-- =============================================================================

do $$
declare
  result jsonb;
  code   text;
begin
  -- 連携済みの人を 1 人つくる
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  result := public.issue_line_link_code('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  code := result ->> 'code';

  set role postgres;
  perform app.link_line_account(code, 'Udddddddddddddddddddddddddddddd4');

  -- 他人は解除できない
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114'); -- A社 viewer
  result := public.unlink_line_account('a0000000-0000-4000-8000-000000000003');
  perform pg_temp.assert(
    (result ->> 'ok')::boolean is false and result ->> 'reason' = 'not_own_record',
    'viewer は他人の連携を解除できない');

  -- 本人は解除できる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  result := public.unlink_line_account('a0000000-0000-4000-8000-000000000003');
  perform pg_temp.assert((result ->> 'ok')::boolean, '本人は自分の連携を解除できる');

  set role postgres;
  perform pg_temp.assert(
    (select line_user_id from public.line_accounts
      where member_id = 'a0000000-0000-4000-8000-000000000003') is null,
    '解除すると LINE のユーザー ID が消える');

  -- admin は他人の分を解除できる（退職者の後始末）
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  result := public.unlink_line_account('a0000000-0000-4000-8000-000000000002');
  perform pg_temp.assert((result ->> 'ok')::boolean, 'admin は他人の連携を解除できる');
end;
$$;

set role postgres;

-- =============================================================================
-- 9. 送信記録
-- =============================================================================

do $$
declare
  result jsonb;
  visible integer;
begin
  result := app.record_line_message(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, 'expense_approved', '本文', 'sent');
  perform pg_temp.assert((result ->> 'ok')::boolean, '送信記録を残せる');

  result := app.record_line_message(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', null, 'expense_approved', '本文', 'bogus');
  perform pg_temp.assert(
    (result ->> 'ok')::boolean is false,
    '知らない状態は記録できない');

  perform pg_temp.assert(
    app.line_sent_this_month('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 1,
    '今月の送信数を数えられる');
  perform pg_temp.assert(
    app.line_sent_this_month('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') = 0,
    '他組織の送信数は混ざらない');

  -- 送信記録は admin 以上だけが読める
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  select count(*) into visible from public.line_messages;
  perform pg_temp.assert(visible = 0, 'member には送信記録が見えない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  select count(*) into visible from public.line_messages;
  perform pg_temp.assert(visible = 1, 'admin には送信記録が見える');
end;
$$;

set role postgres;

select ' 030_assert_line.sql: 全アサーション合格' as result;
