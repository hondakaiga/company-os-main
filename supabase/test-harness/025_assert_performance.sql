-- =============================================================================
-- 025_assert_performance.sql
--   実績管理（018_performance.sql）を DB で検証する。
--
-- 【前提】
--   010_seed_two_orgs.sql の後に実行する。
--   org-a に owner / admin / member / viewer の 4 ロールが揃っているため、
--   ロールごとの出し分けをこの 1 ファイルで確かめられる。
--
-- 【ここで確かめること】
--   - 同じ人・同じ日・同じキャリアでも複数の明細を持てる（内訳が失われない）
--   - 1 人の 1 日の稼働日数は 1 日（明細が何件あっても）
--   - 未提出 / 稼働なし提出 / 稼働ありで提出 が区別できる
--   - 編集は当日のみ本人、未提出の過去日の新規登録は 3 日以内なら本人
--   - キャリアと現場が矛盾する明細を DB が拒否する
--   - 他組織のデータ・マスタには触れない
--   - 明細はクライアントから直接書き込めない
--   - 物理削除できない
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
-- 検証データ（マスタ）
--   会社ごとに違う値であること自体が「設定だけで 2 社目」の実演になる。
--   A 社は docomo / KDDI、B 社は SoftBank だけを扱う。
-- -----------------------------------------------------------------------------

insert into public.performance_carriers
  (id, organization_id, code, name, sort_order,
   uses_mnp, uses_new, uses_up, uses_card, uses_denki, uses_hikari)
values
  ('a4000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'docomo', 'docomo', 1, true, true, true, false, false, false),
  ('a4000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'kddi', 'KDDI', 2, true, true, true, true, true, true),
  ('b4000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'softbank', 'SoftBank', 1, true, true, true, true, true, true);

-- 同じ名前でもキャリアが違えば別の現場（「現場A / docomo」と「現場A / KDDI」）
insert into public.performance_sites (id, organization_id, carrier_id, name) values
  ('a5000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a4000000-0000-4000-8000-000000000001', '現場A'),
  ('a5000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a4000000-0000-4000-8000-000000000002', '現場A'),
  ('a5000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'a4000000-0000-4000-8000-000000000002', '現場B'),
  ('b5000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'b4000000-0000-4000-8000-000000000001', 'B社の現場');

-- A社はクライアント（発注元）を記録する会社、B社は記録しない会社（既定）とする（028）。
-- 同じコードで両方の運用ができることも「設定だけで 2 社目」の実演になる。
insert into public.organization_settings (organization_id, key, value)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'performance_client_enabled', 'true'::jsonb)
on conflict (organization_id, key) do update set value = excluded.value;


-- =============================================================================
-- 1. マスタの制約
-- =============================================================================

do $$
declare
  blocked boolean := false;
begin
  -- 同名でもキャリアが違えば別物（上で 2 件入っている）
  perform pg_temp.assert(
    (select count(*) from public.performance_sites
      where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and name = '現場A') = 2,
    '同じ名前でもキャリアが違えば別の現場として登録できる');

  -- 同名 + 同キャリアは重複させない
  begin
    insert into public.performance_sites (organization_id, carrier_id, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a4000000-0000-4000-8000-000000000001', '現場A');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '同じ名前 + 同じキャリアの現場は重複登録できない');

  -- 1 つも項目を使わないキャリアは意味がない
  blocked := false;
  begin
    insert into public.performance_carriers
      (organization_id, code, name, uses_mnp, uses_new, uses_up, uses_card, uses_denki, uses_hikari)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'empty', '項目なし',
            false, false, false, false, false, false);
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '実績項目を 1 つも使わないキャリアは登録できない');
end
$$;


-- =============================================================================
-- 2. マスタの権限（member は追加できない / admin はできる）
-- =============================================================================

do $$
declare
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  begin
    insert into public.performance_sites (organization_id, carrier_id, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a4000000-0000-4000-8000-000000000002', 'memberが作った現場');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は現場マスタを追加できない');

  blocked := false;
  begin
    insert into public.performance_carriers (organization_id, code, name)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rakuten', '楽天モバイル');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member はキャリアマスタを追加できない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  insert into public.performance_carriers (organization_id, code, name, sort_order)
  values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rakuten', '楽天モバイル', 3);
  perform pg_temp.assert(
    exists (select 1 from public.performance_carriers
             where organization_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and code = 'rakuten'),
    'admin はキャリアを追加できる（会社ごとにキャリアが違っても設定だけで足せる）');

  -- 他組織へのマスタ追加はできない
  blocked := false;
  begin
    insert into public.performance_sites (organization_id, carrier_id, name)
    values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            'b4000000-0000-4000-8000-000000000001', '乗っ取り現場');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'A社の admin は B社に現場を追加できない');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 3. 実績の登録（同日複数明細 / 内訳が失われない / 稼働人日は 1）
-- =============================================================================

do $$
declare
  r        jsonb;
  day_id   uuid;
  today    date := app.today_jst();
  entries  jsonb;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member

  -- 同じ日に 3 明細（同じキャリア × 違う現場 を含む）
  entries := jsonb_build_array(
    jsonb_build_object('carrier_id', 'a4000000-0000-4000-8000-000000000002',
                       'site_id',    'a5000000-0000-4000-8000-000000000002',
                       'client_id',  'a2000000-0000-4000-8000-000000000001',
                       'mnp', 2, 'new', 1),
    jsonb_build_object('carrier_id', 'a4000000-0000-4000-8000-000000000002',
                       'site_id',    'a5000000-0000-4000-8000-000000000003',
                       'client_id',  'a2000000-0000-4000-8000-000000000001',
                       'mnp', 1, 'card', 1),
    jsonb_build_object('carrier_id', 'a4000000-0000-4000-8000-000000000001',
                       'site_id',    'a5000000-0000-4000-8000-000000000001',
                       'client_id',  'a2000000-0000-4000-8000-000000000001',
                       'new', 1, 'up', 1)
  );

  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today, true, '当日の実績', entries);
  perform pg_temp.assert((r ->> 'ok')::boolean, format('member は自分の当日の実績を登録できる（%s）', r));
  perform pg_temp.assert((r ->> 'created')::boolean, '新規として作られる');
  day_id := (r ->> 'performance_day_id')::uuid;

  -- 【移植元の最大の欠陥を再現しないことの確認】
  --   同日・同キャリアで現場が 2 つあっても、どちらも残る
  perform pg_temp.assert(
    (select count(*) from public.performance_entries where performance_day_id = day_id) = 3,
    '同じ人・同じ日に 3 明細を保持できる（内訳が失われない）');

  perform pg_temp.assert(
    (select count(distinct site_id) from public.performance_entries
      where performance_day_id = day_id) = 3,
    '同日・同キャリアで現場が違う明細が別々に残る');

  -- 稼働日数は 1（明細が 3 件あっても 3 日にはならない）
  perform pg_temp.assert(
    (select worked_days from public.v_performance_monthly_by_member
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and year  = extract(year  from today)::integer
        and month = extract(month from today)::integer) = 1,
    '1 日に 3 明細あっても稼働人日は 1');

  -- 件数は合算される
  perform pg_temp.assert(
    (select mnp_total = 3 and new_total = 2 and up_total = 1 and card_total = 1
       from public.v_performance_monthly_by_member
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and year  = extract(year  from today)::integer
        and month = extract(month from today)::integer),
    '件数は項目ごとに合算される（MNP 3 / 新規 2 / UP 1 / クレカ 1）');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 4. 矛盾した入力を拒否する
-- =============================================================================

do $$
declare
  r       jsonb;
  today   date := app.today_jst();
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member

  -- キャリアと現場が一致しない（明細は KDDI、現場は docomo の現場A）
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000001',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 1)));
  perform pg_temp.assert(r ->> 'reason' = 'site_carrier_mismatch',
    'キャリアと現場が一致しない明細は拒否される');

  -- そのキャリアで扱わない項目に件数が入っている（docomo のクレカ）
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000001',
      'site_id',    'a5000000-0000-4000-8000-000000000001',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'card', 1)));
  perform pg_temp.assert(r ->> 'reason' = 'item_not_used_by_carrier',
    'そのキャリアで扱わない項目に件数が入った明細は拒否される');

  -- 他組織の現場は選べない
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'b5000000-0000-4000-8000-000000000001',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 1)));
  perform pg_temp.assert(r ->> 'reason' = 'site_not_found',
    '他組織の現場は選べない');

  -- 他組織のクライアントは選べない
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'client_id',  'b2000000-0000-4000-8000-000000000001',
      'mnp', 1)));
  perform pg_temp.assert(r ->> 'reason' = 'client_not_found',
    '他組織のクライアントは選べない');

  -- クライアントを記録する会社では、クライアントの無い明細は拒否される（028）
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'mnp', 1)));
  perform pg_temp.assert(r ->> 'reason' = 'client_required',
    'クライアントを記録する会社では、クライアントの無い明細は拒否される');

  -- 未来日は登録できない
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today + 1, true, null, '[]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'future_date', '未来の日付は登録できない');

  -- 件数の上限
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 1000)));
  perform pg_temp.assert(r ->> 'reason' = 'count_out_of_range', '件数が 999 を超える明細は拒否される');

  -- 稼働なしなのに明細がある
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 1, false, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 1)));
  perform pg_temp.assert(r ->> 'reason' = 'entries_without_work',
    '「稼働なし」で明細を付けた入力は拒否される');

  -- 同じ人・同じ日の二重登録
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today, true, null, '[]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'duplicate_day',
    '同じ人・同じ日を二重に登録できない（既存の記録へ誘導する）');
  perform pg_temp.assert(r ? 'performance_day_id',
    '二重登録のときは既存の記録の id を返す（画面で編集へ誘導できる）');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 5. 「未提出」「稼働なし提出」「稼働ありで提出」の 3 状態
-- =============================================================================

do $$
declare
  r      jsonb;
  today  date := app.today_jst();
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin

  -- admin が自分の分として「稼働なし」を提出する
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000002', today, false, '定休日', '[]'::jsonb);
  perform pg_temp.assert((r ->> 'ok')::boolean, '「稼働なし」を明細 0 件で提出できる');

  perform pg_temp.assert(
    exists (select 1 from public.performance_days
             where member_id = 'a0000000-0000-4000-8000-000000000002'
               and work_date = today and worked = false and deleted_at is null),
    '「稼働なし」は行として残る（未提出と区別できる）');

  -- 稼働なしの日は稼働人日に数えない。ただし提出はされている。
  perform pg_temp.assert(
    (select worked_days = 0 and submitted_days = 1
       from public.v_performance_monthly_by_member
      where member_id = 'a0000000-0000-4000-8000-000000000002'
        and year  = extract(year  from today)::integer
        and month = extract(month from today)::integer),
    '稼働なしの日は稼働人日に数えないが、提出日数には数える');

  -- 未提出（viewer は行を作っていない）
  perform pg_temp.assert(
    not exists (select 1 from public.performance_days
                 where member_id = 'a0000000-0000-4000-8000-000000000004'
                   and work_date = today and deleted_at is null),
    '提出していない人は行が無い（未提出）');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 6. 稼働ありで実績 0 件の日
--   稼働したのに成果が 0 の日は現実にある。登録できなければ未提出と区別できない。
-- =============================================================================

do $$
declare
  r     jsonb;
  today date := app.today_jst();
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111114'); -- A社 viewer

  -- viewer は登録できない（capability が無い）
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000004', today, true, null, '[]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'insufficient_role',
    'viewer は実績を登録できない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111111'); -- A社 owner
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000001', today, true, '稼働したが成果なし', '[]'::jsonb);
  perform pg_temp.assert((r ->> 'ok')::boolean, '稼働ありで明細 0 件の日を登録できる');

  perform pg_temp.assert(
    (select worked_days = 1 and mnp_total = 0 and entry_count = 0
       from public.v_performance_monthly_by_member
      where member_id = 'a0000000-0000-4000-8000-000000000001'
        and year  = extract(year  from today)::integer
        and month = extract(month from today)::integer),
    '稼働ありで明細 0 件でも稼働人日は 1（生産性は 0 になる）');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 7. 編集できる期間（当日のみ本人 / 未提出の過去日は 3 日以内なら本人）
-- =============================================================================

do $$
declare
  r       jsonb;
  today   date := app.today_jst();
  day_id  uuid;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member

  -- 当日の自分の実績は直せる
  select id into day_id from public.performance_days
   where member_id = 'a0000000-0000-4000-8000-000000000003'
     and work_date = today and deleted_at is null;

  r := public.save_performance_day(
    day_id, 'a0000000-0000-4000-8000-000000000003', today, true, '当日の修正',
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 5)));
  perform pg_temp.assert((r ->> 'ok')::boolean, 'member は当日の自分の実績を修正できる');
  perform pg_temp.assert(
    (select count(*) from public.performance_entries where performance_day_id = day_id) = 1,
    '修正すると明細が入れ替わる（全削除 → 再挿入）');

  -- 未提出の過去日（2 日前）は本人が新規登録できる
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 2, false, '出し忘れ', '[]'::jsonb);
  perform pg_temp.assert((r ->> 'ok')::boolean,
    'member は未提出の 2 日前を自分で新規登録できる（3 日以内）');

  -- 4 日前は本人には出せない
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 4, false, null, '[]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'submit_window_closed',
    'member は 4 日前の実績を新規登録できない');

  -- 登録済みの過去日は本人には直せない（2 日前はさっき登録した）
  select id into day_id from public.performance_days
   where member_id = 'a0000000-0000-4000-8000-000000000003'
     and work_date = today - 2 and deleted_at is null;

  r := public.save_performance_day(
    day_id, 'a0000000-0000-4000-8000-000000000003', today - 2, true, '後から書き換え',
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 99)));
  perform pg_temp.assert(r ->> 'reason' = 'edit_window_closed',
    'member は登録済みの過去日を修正できない（月次集計が後から動かない）');

  -- 他人の実績には触れない
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000002', today - 1, false, null, '[]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'not_own_record',
    'member は他人の実績を登録できない');

  -- 管理者は過去日を修正でき、代理入力もできる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin

  r := public.save_performance_day(
    day_id, 'a0000000-0000-4000-8000-000000000003', today - 2, true, '管理者が訂正',
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000002',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 7)));
  perform pg_temp.assert((r ->> 'ok')::boolean, '管理者は過去日の実績を修正できる');

  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today - 10, true, '管理者が代理入力',
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000001',
      'site_id',    'a5000000-0000-4000-8000-000000000001',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'new', 3)));
  perform pg_temp.assert((r ->> 'ok')::boolean, '管理者は 10 日前でも代理で登録できる');

  perform pg_temp.assert(
    (select created_by from public.performance_days
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = today - 10 and deleted_at is null)
    = '11111111-1111-4111-8111-111111111112',
    '代理入力は created_by に管理者が残る（誰が入れたか追える）');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 8. 同一性の凍結と、明細の直接書き込みの禁止
-- =============================================================================

do $$
declare
  today   date := app.today_jst();
  day_id  uuid;
  blocked boolean := false;
begin
  select id into day_id from public.performance_days
   where member_id = 'a0000000-0000-4000-8000-000000000003'
     and work_date = today and deleted_at is null;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin

  -- 本人・日付は動かせない（動かせると部分一意インデックスをすり抜ける）
  begin
    update public.performance_days set work_date = today - 1 where id = day_id;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '稼働日の work_date は変更できない（作り直す以外にない）');

  blocked := false;
  begin
    update public.performance_days
       set member_id = 'a0000000-0000-4000-8000-000000000002' where id = day_id;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '稼働日の member_id は変更できない');

  -- 明細がある日を「稼働なし」に戻せない
  blocked := false;
  begin
    update public.performance_days set worked = false where id = day_id;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '明細がある日を「稼働なし」に戻せない');

  -- 明細はクライアントから直接書き込めない（関数経由のみ）
  blocked := false;
  begin
    insert into public.performance_entries
      (organization_id, performance_day_id, carrier_id, site_id, client_id, mnp_count)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', day_id,
            'a4000000-0000-4000-8000-000000000002',
            'a5000000-0000-4000-8000-000000000002',
            'a2000000-0000-4000-8000-000000000001', 100);
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '明細はクライアントから直接 INSERT できない（関数経由のみ）');

  blocked := false;
  begin
    update public.performance_entries set mnp_count = 999 where performance_day_id = day_id;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '明細はクライアントから直接 UPDATE できない');

  -- 物理削除はできない（DELETE ポリシーも権限も無い）
  blocked := false;
  begin
    delete from public.performance_entries where performance_day_id = day_id;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '明細を物理削除できない');

  blocked := false;
  begin
    delete from public.performance_days where id = day_id;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '稼働日を物理削除できない');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 9. 論理削除と再登録
-- =============================================================================

do $$
declare
  r         jsonb;
  today     date := app.today_jst();
  day_id    uuid;
  others_id uuid;
begin
  -- 他人の行の id は、RLS の効かない権限で先に取っておく。
  -- member として検索すると行が見えず id が null になり、
  -- 「他人の実績だから拒否された」のか「見つからなかった」のか区別できない。
  select id into others_id from public.performance_days
   where member_id = 'a0000000-0000-4000-8000-000000000002'
     and work_date = today and deleted_at is null;

  perform set_config('role', 'authenticated', true);

  -- member は自分の当日分なら消せる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  select id into day_id from public.performance_days
   where member_id = 'a0000000-0000-4000-8000-000000000003'
     and work_date = today and deleted_at is null;

  r := public.delete_performance_day(day_id);
  perform pg_temp.assert((r ->> 'ok')::boolean, 'member は当日の自分の実績を論理削除できる');

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    exists (select 1 from public.performance_days where id = day_id and deleted_at is not null),
    '論理削除しても行は残る');
  perform set_config('role', 'authenticated', true);

  -- 消した日をもう一度登録できる（部分一意インデックスが deleted_at is null 条件のため）
  r := public.save_performance_day(
    null, 'a0000000-0000-4000-8000-000000000003', today, true, '削除後の再登録',
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'a4000000-0000-4000-8000-000000000002',
      'site_id',    'a5000000-0000-4000-8000-000000000003',
      'client_id',  'a2000000-0000-4000-8000-000000000001',
      'mnp', 4)));
  perform pg_temp.assert((r ->> 'ok')::boolean, '論理削除した日を同じ人で再登録できる');

  -- member は過去日を消せない
  select id into day_id from public.performance_days
   where member_id = 'a0000000-0000-4000-8000-000000000003'
     and work_date = today - 2 and deleted_at is null;
  r := public.delete_performance_day(day_id);
  perform pg_temp.assert(r ->> 'reason' = 'edit_window_closed',
    'member は過去日の実績を論理削除できない');

  -- member は他人の実績を消せない（id を知っていても拒否される）
  perform pg_temp.assert(others_id is not null, '前提: 他人の稼働日が存在する');
  r := public.delete_performance_day(others_id);
  perform pg_temp.assert(r ->> 'reason' = 'not_own_record',
    'member は他人の実績を論理削除できない（id を知っていても拒否される）');

  -- そもそも member には他人の行が見えない（RLS による二重の防御）
  perform pg_temp.assert(
    not exists (select 1 from public.performance_days where id = others_id),
    'member には他人の稼働日がそもそも見えない');

  -- 管理者は消せる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.delete_performance_day(others_id);
  perform pg_temp.assert((r ->> 'ok')::boolean, '管理者は他人の実績も論理削除できる');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 10. 閲覧範囲（member は自分の分だけ / viewer・admin・owner は全件）
-- =============================================================================

do $$
declare
  n bigint;
begin
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  select count(*) into n from public.performance_days;
  perform pg_temp.assert(
    n = (select count(*) from (
           select 1 from public.performance_days limit 1000) t),
    'member でも SELECT 自体は通る（件数の確認は下記）');

  -- member に見えるのは自分の分（または自分が作った行）だけ
  select count(*) into n from public.performance_days
   where member_id <> 'a0000000-0000-4000-8000-000000000003';
  perform pg_temp.assert(n = 0, 'member には他人の実績が見えない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111114'); -- A社 viewer
  select count(distinct member_id) into n from public.performance_days;
  perform pg_temp.assert(n >= 3, format('viewer には組織全体の実績が見える（実際: %s名分）', n));

  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  select count(distinct member_id) into n from public.performance_days;
  perform pg_temp.assert(n >= 3, 'admin には組織全体の実績が見える');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 11. 組織の分離
-- =============================================================================

do $$
declare
  r jsonb;
  n bigint;
begin
  perform set_config('role', 'authenticated', true);

  -- B社 member が自分の会社の実績を登録する
  perform auth.set_test_user('22222222-2222-4222-8222-222222222222');
  r := public.save_performance_day(
    null, 'b0000000-0000-4000-8000-000000000002', app.today_jst(), true, 'B社の実績',
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'b4000000-0000-4000-8000-000000000001',
      'site_id',    'b5000000-0000-4000-8000-000000000001',
      'client_id',  'b2000000-0000-4000-8000-000000000001',
      'mnp', 9)));
  perform pg_temp.assert((r ->> 'ok')::boolean, 'B社も同じ関数で実績を登録できる');

  -- B社はクライアントを記録しない会社。送られてきても保存しない（028）
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select count(*) from public.performance_entries e
       join public.performance_days d on d.id = e.performance_day_id
      where d.organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
        and e.client_id is not null) = 0,
    'クライアントを記録しない会社では、送られたクライアントを保存しない');
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('22222222-2222-4222-8222-222222222222');

  -- クライアントを記録しない会社では、クライアント無しで登録できる（取引先の登録が要らない）
  r := public.save_performance_day(
    null, 'b0000000-0000-4000-8000-000000000002', app.today_jst() - 1, true, null,
    jsonb_build_array(jsonb_build_object(
      'carrier_id', 'b4000000-0000-4000-8000-000000000001',
      'site_id',    'b5000000-0000-4000-8000-000000000001',
      'mnp', 2)));
  perform pg_temp.assert((r ->> 'ok')::boolean,
    'クライアントを記録しない会社では、クライアント無しで実績を登録できる');

  -- A社の最強権限（owner）に B社のデータは 1 行も見えない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111111');

  select count(*) into n from public.performance_days
   where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.assert(n = 0, 'A社 owner に B社の稼働日は見えない');

  select count(*) into n from public.performance_entries
   where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.assert(n = 0, 'A社 owner に B社の実績明細は見えない');

  select count(*) into n from public.performance_sites
   where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.assert(n = 0, 'A社 owner に B社の現場は見えない');

  select count(*) into n from public.performance_carriers
   where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.assert(n = 0, 'A社 owner に B社のキャリアは見えない');

  select count(*) into n from public.v_performance_monthly_by_member
   where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.assert(n = 0, 'A社 owner に B社の月次集計は見えない（ビューも分離されている）');

  -- A社の管理者が B社のメンバーの実績を代理入力することもできない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.save_performance_day(
    null, 'b0000000-0000-4000-8000-000000000002', app.today_jst() - 1, false, null, '[]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'not_a_member',
    'A社の管理者は B社のメンバーの実績を登録できない');

  -- どこにも所属しない人には何も見えない
  perform auth.set_test_user('33333333-3333-4333-8333-333333333331');
  select count(*) into n from public.performance_days;
  perform pg_temp.assert(n = 0, 'どこにも所属しない人に稼働日は見えない');
  select count(*) into n from public.performance_entries;
  perform pg_temp.assert(n = 0, 'どこにも所属しない人に実績明細は見えない');
  select count(*) into n from public.performance_carriers;
  perform pg_temp.assert(n = 0, 'どこにも所属しない人にキャリアは見えない');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 12. 提出設定
--   admin が編集できること（organization_members の owner 限定を迂回しないこと）
-- =============================================================================

do $$
declare
  r       jsonb;
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);

  -- member は提出設定を変更できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  r := public.set_submission_setting(
    'a0000000-0000-4000-8000-000000000003', true, '{mon,tue,wed,thu,fri}'::text[], null);
  perform pg_temp.assert(r ->> 'reason' = 'insufficient_role',
    'member は提出設定を変更できない');

  -- admin は提出設定を変更できる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.set_submission_setting(
    'a0000000-0000-4000-8000-000000000003', true,
    '{mon,tue,wed,thu,fri,sat,sun}'::text[], '毎日提出');
  perform pg_temp.assert((r ->> 'ok')::boolean, 'admin は提出設定を変更できる');

  r := public.set_submission_setting(
    'a0000000-0000-4000-8000-000000000002', true, '{mon,tue,wed,thu,fri}'::text[], '平日のみ');
  perform pg_temp.assert((r ->> 'ok')::boolean, 'admin は人ごとに提出する曜日を変えられる');

  perform pg_temp.assert(
    (select weekdays from public.performance_submission_settings
      where member_id = 'a0000000-0000-4000-8000-000000000002')
    = '{mon,tue,wed,thu,fri}'::text[],
    '曜日が指定どおり保存される');

  -- 曜日の順番と重複を整える
  r := public.set_submission_setting(
    'a0000000-0000-4000-8000-000000000004', false, '{fri,mon,mon,fri}'::text[], '対象外');
  perform pg_temp.assert((r ->> 'ok')::boolean, '提出対象外にできる');
  perform pg_temp.assert(
    (select weekdays from public.performance_submission_settings
      where member_id = 'a0000000-0000-4000-8000-000000000004')
    = '{mon,fri}'::text[],
    '曜日の重複は除かれ、曜日順に並ぶ');

  -- 対象なのに曜日が 0 件は矛盾
  r := public.set_submission_setting(
    'a0000000-0000-4000-8000-000000000001', true, '{}'::text[], null);
  perform pg_temp.assert(r ->> 'reason' = 'weekdays_required',
    '提出対象なのに曜日を 0 件にはできない（外すなら対象外にする）');

  -- 同じメンバーに 2 行作れない
  perform set_config('role', 'postgres', true);
  begin
    insert into public.performance_submission_settings (organization_id, member_id)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a0000000-0000-4000-8000-000000000003');
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, '同じメンバーの提出設定を 2 行持てない');

  -- 本人も自分の提出設定を見られる
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  perform pg_temp.assert(
    exists (select 1 from public.performance_submission_settings
             where member_id = 'a0000000-0000-4000-8000-000000000003'),
    '本人は自分に提出義務があるか確認できる');

  -- 他組織のメンバーの提出設定は変更できない
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  r := public.set_submission_setting(
    'b0000000-0000-4000-8000-000000000002', true, '{mon}'::text[], null);
  perform pg_temp.assert(r ->> 'reason' = 'not_a_member',
    'A社の管理者は B社のメンバーの提出設定を変更できない');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 12-2. 提出対象の日単位の上書き（019）
--
--   曜日では決められないシフト不定の人のための例外。
--   admin 以上しか触れないこと、曜日より強いこと、取り消せることを固定する。
-- =============================================================================

do $$
declare
  r       jsonb;
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);

  -- 023 以降、自分の分は本人（member）も触れる。他人の分は admin だけ。
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000002', '2026-10-06', false, '有給', false);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_own_record',
    'member は他人の提出の例外を作れない');

  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-10-06', false, '有給', false);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false),
    'member は自分の提出の例外を作れる（023）');

  -- 作ったぶんは、このあとの検査に影響しないよう取り消しておく
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-10-06', false, null, true);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '本人は自分の例外を取り消せる');

  -- admin は作れる
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-10-06', false, '有給', false);
  perform pg_temp.assert((r ->> 'ok')::boolean, 'admin は提出の例外を作れる');

  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = '2026-10-06' and deleted_at is null) = 1,
    '例外が 1 行だけ作られる');

  perform pg_temp.assert(
    (select is_required from public.performance_submission_exceptions
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = '2026-10-06' and deleted_at is null) = false,
    '対象外として保存される');

  -- 同じ日をもう一度決め直しても 2 行にならない
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-10-06', true, 'やはり出勤', false);
  perform pg_temp.assert((r ->> 'ok')::boolean, '同じ日の例外を決め直せる');
  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = '2026-10-06' and deleted_at is null) = 1,
    '決め直しても例外は 1 行のまま');
  perform pg_temp.assert(
    (select is_required from public.performance_submission_exceptions
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = '2026-10-06' and deleted_at is null) = true,
    '決め直した内容で上書きされる');

  -- 取り消すと曜日の設定に戻る（行は論理削除）
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-10-06', null, null, true);
  perform pg_temp.assert((r ->> 'ok')::boolean, '例外を取り消せる');
  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = '2026-10-06' and deleted_at is null) = 0,
    '取り消した例外は残らない');

  -- 取り消し済みの日をもう一度決めても 2 行にならない
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-10-06', false, '再度の休み', false);
  perform pg_temp.assert((r ->> 'ok')::boolean, '取り消した日をもう一度決められる');
  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = 'a0000000-0000-4000-8000-000000000003'
        and work_date = '2026-10-06') = 1,
    '取り消しのあとに作り直しても行は増えない');

  -- 無い例外は取り消せない
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', '2026-09-01', null, null, true);
  perform pg_temp.assert(r ->> 'reason' = 'exception_not_found',
    '存在しない例外は取り消せない');

  -- 日付は必須
  r := public.set_submission_exception(
    'a0000000-0000-4000-8000-000000000003', null, false, null, false);
  perform pg_temp.assert(r ->> 'reason' = 'date_required', '日付が無ければ保存できない');

  -- 他組織には及ばない
  r := public.set_submission_exception(
    'b0000000-0000-4000-8000-000000000002', '2026-10-06', false, null, false);
  perform pg_temp.assert(r ->> 'reason' = 'not_a_member',
    'A社の管理者は B社のメンバーの例外を作れない');

  -- 本人は自分の例外を見られる（提出しなくてよい日を知る必要がある）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113');
  perform pg_temp.assert(
    exists (select 1 from public.performance_submission_exceptions
             where member_id = 'a0000000-0000-4000-8000-000000000003'),
    '本人は自分の例外を確認できる');

  -- member が直接 insert できるのは自分の行だけ（RLS / 023）
  begin
    insert into public.performance_submission_exceptions
      (organization_id, member_id, work_date, is_required)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a0000000-0000-4000-8000-000000000002', '2026-10-07', false);
    blocked := false;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は他人の例外を直接 insert できない');

  begin
    insert into public.performance_submission_exceptions
      (organization_id, member_id, work_date, is_required)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            'a0000000-0000-4000-8000-000000000003', '2026-10-08', true);
    blocked := false;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(not blocked, 'member は自分の例外なら直接 insert できる（023）');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 12-3. キャリア × 現場 × クライアントの月次集計ビュー（020）
--
--   キャリア別の画面の数字はここから出る。束ね方を間違えると、
--   別のキャリアの件数が混ざったまま誰も気づけない。
--
--   いちばん効くのは「社員別の集計と合計が一致すること」の確認。
--   同じ明細を別の軸で束ねているだけなので、合計がずれたら必ずどちらかが壊れている。
-- =============================================================================

do $$
declare
  org_a uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
begin
  perform set_config('role', 'postgres', true);

  -- 社員別の集計と、キャリア別の集計の合計が一致する
  perform pg_temp.assert(
    (select coalesce(sum(mnp_total), 0) from public.v_performance_monthly_by_member
      where organization_id = org_a)
    =
    (select coalesce(sum(mnp_total), 0) from public.v_performance_monthly_breakdown
      where organization_id = org_a),
    'MNP の合計が社員別の集計と一致する（取りこぼしも二重計上もない）');

  perform pg_temp.assert(
    (select coalesce(sum(new_total + up_total + card_total + denki_total + hikari_total), 0)
       from public.v_performance_monthly_by_member where organization_id = org_a)
    =
    (select coalesce(sum(new_total + up_total + card_total + denki_total + hikari_total), 0)
       from public.v_performance_monthly_breakdown where organization_id = org_a),
    'MNP 以外の項目の合計も社員別の集計と一致する');

  perform pg_temp.assert(
    (select coalesce(sum(entry_count), 0) from public.v_performance_monthly_by_member
      where organization_id = org_a)
    =
    (select coalesce(sum(entry_count), 0) from public.v_performance_monthly_breakdown
      where organization_id = org_a),
    '明細の件数も一致する');

  -- 現場が違えば別の行になる（同じキャリアでも束ねない）
  perform pg_temp.assert(
    (select count(*) from public.v_performance_monthly_breakdown
      where organization_id = org_a
        and carrier_id = 'a4000000-0000-4000-8000-000000000002') >= 2,
    '同じキャリアでも現場が違えば別の行として集計される');

  perform pg_temp.assert(
    (select count(distinct site_id) from public.v_performance_monthly_breakdown
      where organization_id = org_a
        and carrier_id = 'a4000000-0000-4000-8000-000000000002') >= 2,
    '現場が別々に残る（内訳が失われない）');

  -- 「稼働なし」の日は 1 行も作らない（明細が無いため）
  perform pg_temp.assert(
    not exists (
      select 1 from public.v_performance_monthly_breakdown b
      where b.organization_id = org_a
        and b.entry_count = 0
    ),
    '明細が 0 件の行は作らない（稼働なしの日は入らない）');

  -- 人日は「人 × 日」。1 行あたり少なくとも 1
  perform pg_temp.assert(
    (select bool_and(member_days >= 1) from public.v_performance_monthly_breakdown
      where organization_id = org_a),
    '人日は 1 以上（稼働した日しか入らない）');

  -- 組織をまたがない
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin
  perform pg_temp.assert(
    not exists (
      select 1 from public.v_performance_monthly_breakdown
       where organization_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    ),
    'A社の管理者に B社のキャリア別集計は見えない');

  perform auth.set_test_user('11111111-1111-4111-8111-111111111199');
  perform pg_temp.assert(
    (select count(*) from public.v_performance_monthly_breakdown) = 0,
    'どこにも所属しない人にキャリア別集計は見えない');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 12-4. 期間合計の関数（021）
--
--   前月比はこの関数の戻り値で決まる。RLS が効いていないと、
--   member に他人の実績を含む合計が見えてしまう。
-- =============================================================================

do $$
declare
  org_a uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  t     date := app.today_jst();
  r     record;
  mine  record;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin

  select * into r from public.performance_range_totals(org_a, t - 400, t + 1);

  -- 月次ビューの合計と一致する（同じ明細を別の方法で足しているだけ）
  perform pg_temp.assert(
    r.mnp_total = (select coalesce(sum(mnp_total), 0) from public.v_performance_monthly_by_member
                    where organization_id = org_a),
    '期間合計の MNP が月次ビューの合計と一致する');

  perform pg_temp.assert(
    r.entry_count = (select coalesce(sum(entry_count), 0) from public.v_performance_monthly_by_member
                      where organization_id = org_a),
    '期間合計の明細件数が月次ビューと一致する');

  perform pg_temp.assert(
    r.submitted_days >= r.worked_days,
    '提出日数は稼働日数以上（稼働なしの日も提出に数える）');

  -- 期間の外は数えない
  perform pg_temp.assert(
    (select mnp_total from public.performance_range_totals(org_a, t + 10, t + 20)) = 0,
    '期間の外の実績は数えない');

  -- 人を絞れる
  select * into mine from public.performance_range_totals(
    org_a, t - 400, t + 1, 'a0000000-0000-4000-8000-000000000003');
  perform pg_temp.assert(mine.mnp_total <= r.mnp_total, '人で絞ると合計は全体以下になる');

  -- member には自分の分しか見えない（security invoker で RLS が効いている）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111113'); -- A社 member
  select * into mine from public.performance_range_totals(org_a, t - 400, t + 1);
  perform pg_temp.assert(
    mine.mnp_total = (select coalesce(sum(e.mnp_count), 0)
                        from public.performance_days d
                        join public.performance_entries e on e.performance_day_id = d.id
                       where d.member_id = 'a0000000-0000-4000-8000-000000000003'
                         and d.deleted_at is null),
    'member には自分の実績だけが合計される（他人の分が混ざらない）');

  -- 他組織を指定しても 0（RLS で 1 行も見えない）
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112');
  perform pg_temp.assert(
    (select coalesce(mnp_total, 0) from public.performance_range_totals(
       'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', t - 400, t + 1)) = 0,
    'A社の管理者が B社を指定しても合計は 0');

  perform set_config('role', 'postgres', true);
end
$$;


-- =============================================================================
-- 13. 既存の organization_members の権限境界が変わっていないこと
--   提出設定を別テーブルにした理由そのものの確認。
-- =============================================================================

do $$
declare
  blocked boolean := false;
begin
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user('11111111-1111-4111-8111-111111111112'); -- A社 admin

  begin
    update public.organization_members
       set display_name = 'adminが書き換えた'
     where id = 'a0000000-0000-4000-8000-000000000003';
    -- RLS で 0 行になるだけで例外は出ないため、更新されたかどうかで判定する
    if found then
      blocked := false;
    else
      blocked := true;
    end if;
  exception when others then
    blocked := true;
  end;
  perform pg_temp.assert(blocked,
    'admin は organization_members を更新できない（owner 限定の境界を緩めていない）');

  perform set_config('role', 'postgres', true);
end
$$;

reset role;

select '025_assert_performance.sql: 全アサーション合格' as result;


-- =============================================================================
-- 出勤予定（023）
--
-- 【ここで確かめること】
--   - 1 か月ぶんの出勤予定を 1 回で置き換えられる
--   - 保存後の対象日は、渡した日付そのものになる（足すのではなく置き換え）
--   - 月の外の日付は無視する
--   - 自分の予定は本人（member）も入れられる
--   - 他人の予定は管理者だけ
--   - 他社のメンバーには入れられない
--   - 「出勤予定で決める」人は曜日を見ない
-- =============================================================================

do $$
declare
  a_owner  uuid := '11111111-1111-4111-8111-111111111111'; -- A社 owner（ユーザー）
  a_member uuid := '11111111-1111-4111-8111-111111111113'; -- A社 member（ユーザー）
  b_owner  uuid := '22222222-2222-4222-8222-222222222221'; -- B社 owner（ユーザー）
  staff    uuid := 'a0000000-0000-4000-8000-000000000003'; -- A社 member（所属）
  admin_   uuid := 'a0000000-0000-4000-8000-000000000002'; -- A社 admin（所属）
  r   jsonb;
  cnt integer;
begin
  perform set_config('role', 'authenticated', true);

  raise notice '--- 出勤予定: まとめて置き換える ---';

  perform auth.set_test_user(a_owner);

  -- まず「出勤予定で決める」に切り替える
  r := public.set_submission_setting(staff, true,
         array['mon','tue','wed','thu','fri']::text[], 'シフト制', true);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false),
    '「出勤予定で決める」に切り替えられる');
  perform pg_temp.assert(
    (select uses_schedule from public.performance_submission_settings where member_id = staff),
    '決め方が保存される');

  -- 管理者が 3 日ぶん入れる
  r := public.set_submission_schedule(staff, 2026, 10,
         array['2026-10-01','2026-10-02','2026-10-05']::date[], 'シフト表 10 月分');
  perform pg_temp.assert(
    coalesce((r ->> 'ok')::boolean, false) and (r ->> 'required_days')::integer = 3,
    '管理者が 1 か月ぶんの予定をまとめて入れられる');

  select count(*) into cnt from public.performance_submission_exceptions
   where member_id = staff and is_required and deleted_at is null
     and work_date between '2026-10-01' and '2026-10-31';
  perform pg_temp.assert(cnt = 3, '選んだ日だけが対象になる');

  -- 置き換え: 2 日に減らすと、前の 3 日は残らない
  r := public.set_submission_schedule(staff, 2026, 10,
         array['2026-10-20','2026-10-21']::date[], null);
  perform pg_temp.assert((r ->> 'required_days')::integer = 2, '少ない日数で保存し直せる');

  select count(*) into cnt from public.performance_submission_exceptions
   where member_id = staff and is_required and deleted_at is null
     and work_date between '2026-10-01' and '2026-10-31';
  perform pg_temp.assert(cnt = 2, '前に入れた予定は置き換わる（足されない）');

  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = staff and work_date = '2026-10-01' and deleted_at is null) = 0,
    '外した日の行は取り消される');

  -- 月の外の日付は無視する
  r := public.set_submission_schedule(staff, 2026, 10,
         array['2026-10-10','2026-09-30','2026-11-01']::date[], null);
  perform pg_temp.assert((r ->> 'required_days')::integer = 1, '月の外の日付は数えない');
  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = staff and work_date in ('2026-09-30','2026-11-01')
        and deleted_at is null) = 0,
    '月の外の日付の行は作らない');

  -- 空で保存できる（その月は予定なし）
  r := public.set_submission_schedule(staff, 2026, 10, '{}'::date[], null);
  perform pg_temp.assert(
    coalesce((r ->> 'ok')::boolean, false) and (r ->> 'required_days')::integer = 0,
    '予定を空にできる');

  -- 月の指定が不正なら断る
  r := public.set_submission_schedule(staff, 2026, 13, '{}'::date[], null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_month',
    '13 月は受け付けない');

  raise notice '--- 出勤予定: 権限 ---';

  -- 本人（member）が自分の予定を入れられる
  perform auth.set_test_user(a_member);
  r := public.set_submission_schedule(staff, 2026, 11,
         array['2026-11-02','2026-11-03']::date[], '自分で入力');
  perform pg_temp.assert(
    coalesce((r ->> 'ok')::boolean, false) and (r ->> 'required_days')::integer = 2,
    '本人は自分の出勤予定を入れられる');

  -- 他人の予定は入れられない
  r := public.set_submission_schedule(admin_, 2026, 11, array['2026-11-02']::date[], null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_own_record',
    'member は他人の出勤予定を入れられない');

  -- 他社のメンバーには入れられない
  perform auth.set_test_user(b_owner);
  r := public.set_submission_schedule(staff, 2026, 11, array['2026-11-10']::date[], null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_a_member',
    'B社の owner は A社のメンバーの出勤予定を入れられない');

  raise notice '--- 出勤予定: 曜日の設定との関係 ---';

  perform auth.set_test_user(a_owner);

  -- 曜日で決める人に予定を入れると、
  -- 曜日で対象になる日のうち選ばなかった日に「対象外」が残る
  r := public.set_submission_setting(admin_, true,
         array['mon','tue','wed','thu','fri']::text[], null, false);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '曜日で決めるに戻せる');

  -- 2026-12-01 は火曜、12-02 は水曜、12-05 は土曜
  r := public.set_submission_schedule(admin_, 2026, 12, array['2026-12-01']::date[], null);
  perform pg_temp.assert((r ->> 'required_days')::integer = 1,
    '曜日で決める人にも予定を入れられる');

  perform pg_temp.assert(
    (select is_required from public.performance_submission_exceptions
      where member_id = admin_ and work_date = '2026-12-01' and deleted_at is null),
    '選んだ日は対象になる');
  perform pg_temp.assert(
    (select is_required = false from public.performance_submission_exceptions
      where member_id = admin_ and work_date = '2026-12-02' and deleted_at is null),
    '曜日では対象だが選ばなかった平日は、明示的に対象外になる');
  perform pg_temp.assert(
    (select count(*) from public.performance_submission_exceptions
      where member_id = admin_ and work_date = '2026-12-05' and deleted_at is null) = 0,
    'もともと対象でない土曜には行を作らない');

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ''
\echo '================================================'
\echo ' 出勤予定（023）に合格しました'
\echo '================================================'
