-- =============================================================================
-- 050_assert_invoices.sql
--   請求書の発行（要件 6-1〜6-3）と受領の手動登録（要件 6-8）を DB で検証する。
--
-- 【前提】
--   040_assert_acceptance.sql の後に実行する。'alpha' / 'beta' の 2 社がある。
--
-- 【ここで確かめること】
--   - 金額は DB が明細から計算し、TypeScript（tax.ts）と一致する
--   - 番号は会社ごと・年ごとに連番で、破棄しても欠番を作らない
--   - 利用者は金額を直接書き換えられない
--   - 送信・予約は admin 以上。同じ請求書を二重に送信開始できない
--   - 送信済みは変更できない。予約は時刻が来たものだけが 1 回だけ取られる
--   - 他社の請求書には触れない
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

-- 048 から、標準のメンバーは請求書を作れない。このファイルの検証では、beta 社の担当者（メンバー）に
-- 「請求書を作る」役職を付けて試す（最後に外す）
do $$
declare
  beta uuid := (select id from public.organizations where slug = 'beta');
  role_id uuid;
begin
  insert into public.organization_roles (organization_id, name, capabilities)
    values (beta, '検証: 請求書担当',
            array['expense.create', 'performance.create', 'invoice.create', 'received_invoice.create'])
    returning id into role_id;
  update public.organization_members set custom_role_id = role_id
   where id = (select m.id from public.organization_members m
                where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1);
end;
$$;

do $$
declare
  alpha uuid := (select id from public.organizations where slug = 'alpha');
  beta  uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid; staff_user uuid; alpha_owner_user uuid;
  partner uuid; alpha_partner uuid;
  pdf uuid;
  items jsonb := '[
    {"name":"業務委託費","quantity":3,"unit_price":3333,"tax_rate":10},
    {"name":"軽減税率の品目","quantity":1,"unit_price":1231,"tax_rate":8},
    {"name":"端数のある数量","quantity":1.5,"unit_price":333,"tax_rate":10},
    {"name":"値引き, カンマ入り","quantity":1,"unit_price":-500,"tax_rate":10},
    {"name":"立替金","quantity":1,"unit_price":1000,"tax_rate":0}
  ]'::jsonb;
  r jsonb;
  inv1 uuid; inv2 uuid; inv3 uuid; inv4 uuid; inv5 uuid; inv_nn uuid;
  n1 text; n2 text;
  row_ public.invoices%rowtype;
  blocked boolean;
  claimed integer;
  recv uuid;
  touched integer;
  year_ text := extract(year from current_date)::text;
  -- 030 で採番を試しているため、番号は「今の続き」を期待値にする
  base_seq integer;
  alpha_seq integer;
begin
  raise notice '--- 請求書: 作成と金額計算 ---';

  base_seq := coalesce((select last_number from public.invoice_counters
                         where organization_id = beta and year = year_::integer), 0);
  alpha_seq := coalesce((select last_number from public.invoice_counters
                          where organization_id = alpha and year = year_::integer), 0);

  select m.user_id into owner_user from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;
  select m.user_id into staff_user from public.organization_members m
   where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1;
  select m.user_id into alpha_owner_user from public.organization_members m
   where m.organization_id = alpha and m.role = 'owner' and m.user_id is not null limit 1;

  insert into public.partners (organization_id, name, department, contact_name, email, category)
  values (beta, '株式会社サンプル', '経理部', '山田 太郎', 'keiri@sample.example.com', '売上')
  returning id into partner;

  insert into public.partners (organization_id, name, email)
  values (alpha, 'アルファの取引先', 'ap@alpha-partner.example.com')
  returning id into alpha_partner;

  -- 送る PDF の代わり（Storage の実体は要らない。所在の行だけあればよい）
  insert into public.files (organization_id, provider, bucket, path, filename, mime_type, size_bytes)
  values (beta, 'supabase', 'documents', beta || '/invoices/test.pdf', 'test.pdf', 'application/pdf', 1)
  returning id into pdf;

  -- 端数処理を ceil にして作る
  update public.organization_settings set value = '"ceil"'::jsonb
   where organization_id = beta and key = 'tax_round';

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(staff_user);

  r := public.save_invoice(null, partner, current_date, current_date + 30, '9月分 業務委託', null, items);
  perform pg_temp.assert((r ->> 'ok')::boolean, 'member が請求書を作成できる');
  inv1 := (r ->> 'invoice_id')::uuid;
  n1 := r ->> 'invoice_number';

  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv1;

  perform pg_temp.assert(row_.status = 'pending_approval', '作成した時点では「送信待ち」（送信されない）');
  perform pg_temp.assert(
    row_.subtotal_10 = 9998 and row_.tax_10 = 1000 and row_.subtotal_8 = 1231 and row_.tax_8 = 99
      and row_.subtotal_exempt = 1000 and row_.total = 13328,
    format('ceil: 金額が tax.ts と一致する（10%%対象 %s / 税 %s / 8%%対象 %s / 税 %s / 合計 %s）',
           row_.subtotal_10, row_.tax_10, row_.subtotal_8, row_.tax_8, row_.total)
  );
  perform pg_temp.assert(
    (select line_amount from public.invoice_items where invoice_id = inv1 and line_no = 3) = 499,
    '行金額は floor(数量 × 単価)（1.5 × 333 = 499.5 → 499）'
  );
  perform pg_temp.assert(
    (select name from public.invoice_items where invoice_id = inv1 and line_no = 4) = '値引き, カンマ入り',
    '品目名にカンマが含まれても壊れない'
  );
  perform pg_temp.assert(row_.tax_round = 'ceil', '計算に使った端数処理を請求書に記録する');
  perform pg_temp.assert(
    row_.bill_to_snapshot ->> 'contact_name' = '山田 太郎' and row_.recipients = array['keiri@sample.example.com'],
    '宛名を凍結し、送信先の初期値を取引先のメールにする'
  );
  perform pg_temp.assert(n1 is null and row_.invoice_number is null and row_.sequence_number is null,
    '作成した時点では番号を付けない（034）');

  -- 番号は承認者（admin 以上）が送信・予約するときに付ける
  perform set_config('role', 'authenticated', true);
  r := public.assign_invoice_number(inv1);
  perform pg_temp.assert(r ->> 'reason' = 'insufficient_role', 'member は番号を付けられない');
  perform auth.set_test_user(owner_user);
  r := public.assign_invoice_number(inv1);
  n1 := r ->> 'invoice_number';
  perform pg_temp.assert(
    -- 039 から接頭辞は会社設定に置かない（古い番号の付け方の互換の確認なので、無ければ INV）
    n1 = coalesce((select value #>> '{}' from public.organization_settings
           where organization_id = beta and key = 'invoice_number_prefix'), 'INV') || '-' || year_ || '-' || lpad((base_seq + 1)::text, 4, '0'),
    format('番号は {接頭辞}-{年}-{4桁}（%s）', n1)
  );
  r := public.assign_invoice_number(inv1);
  perform pg_temp.assert(r ->> 'invoice_number' = n1 and (r ->> 'assigned')::boolean = false,
    'もう一度呼んでも同じ番号（番号を 2 つ使わない）');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select last_number from public.invoice_counters
      where organization_id = beta and year = year_::integer and doc_type = 'invoice') = base_seq + 1,
    '連番は 1 つだけ進む');
  blocked := false;
  begin
    update public.invoices set invoice_number = 'X-1' where id = inv1;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '付いた番号は書き換えられない');
  perform auth.set_test_user(staff_user);

  -- 端数処理を切り替えると税額だけが変わる（修正で再計算される）
  update public.organization_settings set value = '"floor"'::jsonb
   where organization_id = beta and key = 'tax_round';
  perform set_config('role', 'authenticated', true);
  r := public.save_invoice(inv1, partner, current_date, current_date + 30, '9月分 業務委託', null, items);
  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv1;
  perform pg_temp.assert(row_.tax_10 = 999 and row_.tax_8 = 98 and row_.total = 13326,
    'floor: 金額が tax.ts と一致する（合計 13326）');

  update public.organization_settings set value = '"round"'::jsonb
   where organization_id = beta and key = 'tax_round';
  perform set_config('role', 'authenticated', true);
  r := public.save_invoice(inv1, partner, current_date, current_date + 30, '9月分 業務委託', null, items);
  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv1;
  perform pg_temp.assert(row_.tax_10 = 1000 and row_.tax_8 = 98 and row_.total = 13327,
    'round: 金額が tax.ts と一致する（合計 13327）');
  perform pg_temp.assert(row_.invoice_number = n1, '修正しても請求書番号は変わらない');

  raise notice '--- 請求書: 利用者は金額を書き換えられない ---';

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  blocked := false;
  begin
    update public.invoices set total = 1 where id = inv1;
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'owner であっても請求書の金額を直接書き換えられない');

  blocked := false;
  begin
    update public.invoice_items set unit_price = 1 where invoice_id = inv1;
  exception when insufficient_privilege then blocked := true;
  end;
  perform pg_temp.assert(blocked, '明細も直接書き換えられない');

  r := public.save_invoice(null, partner, current_date, current_date + 30, '不正な明細', null,
                           '[{"name":"x","quantity":1.0001,"unit_price":100}]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'invalid_item', '数量の小数は第 3 位まで');

  r := public.save_invoice(null, partner, current_date, current_date + 30, '不正な税率', null,
                           '[{"name":"x","quantity":1,"unit_price":100,"tax_rate":5}]'::jsonb);
  perform pg_temp.assert(r ->> 'reason' = 'invalid_item', '税率は 10 / 8 / 0 のみ');

  raise notice '--- 請求書: 送信の権限と二重送信 ---';

  perform auth.set_test_user(staff_user);
  r := public.begin_invoice_send(inv1, 'now', null, array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert(r ->> 'reason' = 'insufficient_role', 'member は送信できない（承認者のみ）');

  perform auth.set_test_user(alpha_owner_user);
  r := public.begin_invoice_send(inv1, 'now', null, array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert(r ->> 'reason' = 'not_a_member', '他社の owner は送信できない');

  perform auth.set_test_user(owner_user);
  r := public.begin_invoice_send(inv1, 'now', null, array['keiri@sample.example.com'], null);
  perform pg_temp.assert(r ->> 'reason' = 'pdf_required', 'PDF を確認せずに送信できない');

  r := public.begin_invoice_send(inv1, 'now', null, array['not-an-address'], pdf);
  perform pg_temp.assert(r ->> 'reason' = 'invalid_recipient', '宛先の形式を確認する');

  r := public.begin_invoice_send(inv1, 'now', null, array[' Keiri@Sample.example.com '], pdf);
  perform pg_temp.assert((r ->> 'ok')::boolean, '承認者が送信を開始できる');

  r := public.begin_invoice_send(inv1, 'now', null, array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert(r ->> 'reason' = 'not_sendable', '同じ請求書を二重に送信開始できない');

  r := public.finish_invoice_send(inv1, false, 'Resend が 500 を返した');
  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv1;
  perform pg_temp.assert(row_.status = 'approved' and row_.send_error is not null,
    '送信に失敗したら「承認済み・未送信」に戻り、原因が残る');

  perform set_config('role', 'authenticated', true);
  r := public.begin_invoice_send(inv1, 'now', null, array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert((r ->> 'ok')::boolean, '失敗した請求書は再送できる');
  r := public.finish_invoice_send(inv1, true, null);

  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv1;
  perform pg_temp.assert(
    row_.status = 'sent' and row_.sent_at is not null and row_.send_attempts = 2
      and row_.recipients = array['keiri@sample.example.com'] and row_.send_error is null,
    '送信済みになり、送信日時・回数・宛先が残る'
  );

  blocked := false;
  begin
    update public.invoices set recipients = array['other@example.com'] where id = inv1;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済みの宛先は書き換えられない');

  perform set_config('role', 'authenticated', true);
  r := public.save_invoice(inv1, partner, current_date, current_date + 30, '書き換え', null, items);
  perform pg_temp.assert(r ->> 'reason' = 'not_editable', '送信済みの請求書は修正できない（再発行する）');

  r := public.discard_invoice(inv1, 'test');
  perform pg_temp.assert(r ->> 'reason' = 'not_discardable', '送信済みの請求書は破棄できない');

  raise notice '--- 請求書: 予約送信 ---';

  r := public.save_invoice(null, partner, current_date, current_date + 30, '予約する請求書', null, items);
  inv2 := (r ->> 'invoice_id')::uuid;

  -- 039 から番号を付けない: 番号の無いまま予約・送信できる（別の請求書で確かめて、破棄しておく）
  r := public.save_invoice(null, partner, current_date, current_date + 30, '番号なしで予約する請求書', null, items);
  inv_nn := (r ->> 'invoice_id')::uuid;
  r := public.begin_invoice_send(inv_nn, 'schedule', now() + interval '3 hours', array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '番号の無い請求書も予約・送信できる（039）');
  perform pg_temp.assert(
    (select invoice_number is null and status = 'scheduled' from public.invoices where id = inv_nn),
    '予約しても番号は付かない（039）');
  r := public.discard_invoice(inv_nn, '試験');
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '番号の無い予約済みの請求書を破棄できる');

  -- 以前の版のアプリが番号を付けても動く（assign_invoice_number は残してある）

  r := public.assign_invoice_number(inv2);
  n2 := r ->> 'invoice_number';
  perform pg_temp.assert(n2 = split_part(n1, '-', 1) || '-' || year_ || '-' || lpad((base_seq + 2)::text, 4, '0'),
    format('次の番号は 1 つ進む（%s）', n2));

  r := public.begin_invoice_send(inv2, 'schedule', now() - interval '1 hour', array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert(r ->> 'reason' = 'schedule_in_past', '過去の時刻には予約できない');

  r := public.begin_invoice_send(inv2, 'schedule', now() + interval '2 hours', array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert((r ->> 'ok')::boolean, '承認者が予約を承認できる');

  -- Cron は利用者のセッションを持たない（service_role）
  perform set_config('role', 'postgres', true);
  perform auth.set_test_user(null);
  select count(*) into claimed from public.claim_due_invoices(20) where invoice_id = inv2;
  perform pg_temp.assert(claimed = 0, '予約時刻の前は送信されない');
  perform auth.set_test_user(owner_user);

  -- 予約を承認したあとで修正すると、承認と予約が取り消される
  perform set_config('role', 'authenticated', true);
  r := public.save_invoice(inv2, partner, current_date, current_date + 30, '予約する請求書（修正）', null, items);
  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv2;
  perform pg_temp.assert(
    row_.status = 'pending_approval' and row_.scheduled_at is null and row_.approved_at is null
      and row_.pdf_file_id is null and row_.invoice_number = n2,
    '承認後に修正すると承認・予約・PDF が取り消され、番号は据え置き'
  );

  perform set_config('role', 'authenticated', true);
  r := public.begin_invoice_send(inv2, 'schedule', now() + interval '2 hours', array['keiri@sample.example.com'], pdf);
  perform set_config('role', 'postgres', true);
  -- 時刻を進めた代わりに、予約時刻を過去へずらす
  update public.invoices set scheduled_at = now() - interval '1 minute' where id = inv2;
  perform auth.set_test_user(null);

  select count(*) into claimed from public.claim_due_invoices(20) where invoice_id = inv2;
  perform pg_temp.assert(claimed = 1, '予約時刻を過ぎた請求書を Cron が取る');
  select count(*) into claimed from public.claim_due_invoices(20) where invoice_id = inv2;
  perform pg_temp.assert(claimed = 0, '同じ予約を二度取らない（二重送信しない）');

  perform pg_temp.assert(
    (select status from public.invoices where id = inv2) = 'sending',
    '取られた請求書は「送信中」になる'
  );
  r := public.finish_invoice_send(inv2, true, null);
  perform pg_temp.assert(
    (select status from public.invoices where id = inv2) = 'sent',
    'Cron（利用者なし）でも送信結果を記録できる'
  );

  raise notice '--- 請求書: 破棄と欠番 ---';

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(staff_user);
  r := public.save_invoice(null, partner, current_date, current_date + 30, '破棄する請求書', null, items);
  inv3 := (r ->> 'invoice_id')::uuid;
  r := public.discard_invoice(inv3, '宛先違い');
  perform pg_temp.assert((r ->> 'ok')::boolean, '作成した本人は承認前の請求書を破棄できる');

  perform pg_temp.assert(
    (select invoice_number is null and status = 'discarded' from public.invoices where id = inv3),
    '番号の無い作りかけは、番号を使わずに破棄（削除）される');

  r := public.save_invoice(null, partner, current_date, current_date + 30, '次の請求書', null, items);
  inv4 := (r ->> 'invoice_id')::uuid;
  perform auth.set_test_user(owner_user);
  r := public.assign_invoice_number(inv4);
  perform pg_temp.assert(
    right(r ->> 'invoice_number', 4) = lpad((base_seq + 3)::text, 4, '0'),
    format('作りかけを破棄しても欠番にならない（次は %s）', r ->> 'invoice_number')
  );

  -- 番号が付いたあとで破棄したものは、破棄済みとして番号ごと残る
  r := public.save_invoice(null, partner, current_date, current_date + 30, '番号のあとで取りやめ', null, items);
  inv5 := (r ->> 'invoice_id')::uuid;
  r := public.assign_invoice_number(inv5);
  r := public.discard_invoice(inv5, '承認前に取りやめ');
  perform pg_temp.assert(
    (select invoice_number is not null and status = 'discarded' from public.invoices where id = inv5),
    '番号の付いた請求書を破棄すると、番号ごと破棄済みとして残る（欠番にしない）');

  perform set_config('role', 'postgres', true);
  blocked := false;
  begin
    update public.invoices set status = 'pending_approval' where id = inv3;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '破棄した請求書は復活させられない');

  raise notice '--- 請求書: 会社ごとの独立 ---';

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(alpha_owner_user);
  r := public.save_invoice(null, alpha_partner, current_date, current_date + 30, 'アルファの請求書', null, items);
  r := public.assign_invoice_number((r ->> 'invoice_id')::uuid);
  perform pg_temp.assert(right(r ->> 'invoice_number', 4) = lpad((alpha_seq + 1)::text, 4, '0'),
    format('別の会社の番号は、その会社の連番で続く（%s）', r ->> 'invoice_number'));

  r := public.save_invoice(null, partner, current_date, current_date + 30, '他社の取引先', null, items);
  perform pg_temp.assert(r ->> 'reason' = 'not_a_member', '他社の取引先で請求書を作れない');

  perform pg_temp.assert(
    (select count(*) from public.invoices where organization_id = beta) = 0,
    '他社の請求書は 1 件も見えない'
  );

  raise notice '--- 受領請求書: 画面からの登録 ---';

  perform auth.set_test_user(staff_user);
  insert into public.received_invoices (organization_id, source, status, issuer_name_raw, amount, confirmed_at)
  values (beta, 'upload', 'unconfirmed', '仕入先', 55000, now())
  returning id into recv;
  perform pg_temp.assert(true, 'member が受領請求書を「未確認」で登録できる');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select confirmed_at is null from public.received_invoices where id = recv),
    '登録時に確認日時を先に埋めることはできない'
  );
  perform set_config('role', 'authenticated', true);

  blocked := false;
  begin
    insert into public.received_invoices (organization_id, source, status)
    values (beta, 'inbound_email', 'unconfirmed');
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'メール経由を装って登録できない（Webhook だけが登録する）');

  blocked := false;
  begin
    insert into public.received_invoices (organization_id, source, status)
    values (beta, 'upload', 'confirmed');
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '確認済みで登録できない（必ず人が確認する）');

  raise notice '--- 受領請求書: 確認と支払 ---';

  update public.received_invoices set status = 'confirmed', due_date = current_date + 20 where id = recv;
  get diagnostics touched = row_count;
  perform pg_temp.assert(touched = 0, 'member は確認済にできない（確認は admin 以上）');

  perform auth.set_test_user(owner_user);
  blocked := false;
  begin
    update public.received_invoices set status = 'confirmed' where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '支払期日が空のままでは確認済にできない');

  blocked := false;
  begin
    update public.received_invoices set status = 'paid', paid_on = current_date where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '確認を飛ばして支払済にできない');

  update public.received_invoices set status = 'confirmed', due_date = current_date + 20 where id = recv;
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select confirmed_at is not null and confirmed_by = (select id from public.organization_members
        where organization_id = beta and user_id = owner_user)
       from public.received_invoices where id = recv),
    '確認した人と日時を DB が記録する'
  );
  perform set_config('role', 'authenticated', true);

  blocked := false;
  begin
    update public.received_invoices set amount = 1 where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '確認済の金額は変更できない');

  blocked := false;
  begin
    update public.received_invoices set status = 'paid' where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '支払日がなければ支払済にできない');

  update public.received_invoices set status = 'paid', paid_on = current_date, payment_method = '振込' where id = recv;
  perform pg_temp.assert(
    (select status from public.received_invoices where id = recv) = 'paid',
    '確認済 → 支払済にできる'
  );

  update public.received_invoices set note = '9月末振込済' where id = recv;
  perform pg_temp.assert(true, '支払済でも備考は追記できる');

  blocked := false;
  begin
    update public.received_invoices set status = 'unconfirmed' where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '支払済は戻せない');

  blocked := false;
  begin
    update public.received_invoices set amount = 2 where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '支払済の金額は変更できない');

  raise notice '--- 請求書: 送信中のまま止まったものを戻す ---';

  r := public.begin_invoice_send(inv4, 'now', null, array['keiri@sample.example.com'], pdf);
  perform pg_temp.assert((r ->> 'ok')::boolean, '送信を開始する');
  r := public.recover_stuck_invoice(inv4);
  perform pg_temp.assert(r ->> 'reason' = 'still_sending', '送信を始めたばかりの請求書は戻さない');

  perform set_config('role', 'postgres', true);
  update public.invoices set last_send_attempt_at = now() - interval '20 minutes' where id = inv4;
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user(staff_user);
  r := public.recover_stuck_invoice(inv4);
  perform pg_temp.assert(r ->> 'reason' = 'insufficient_role', 'member は送信中の請求書を戻せない');

  perform auth.set_test_user(owner_user);
  r := public.recover_stuck_invoice(inv4);
  perform pg_temp.assert(
    r ->> 'status' = 'approved' and (select send_error is not null from public.invoices where id = inv4),
    '送信成功の記録がなければ「未送信」に戻して再送できるようにする'
  );

  r := public.begin_invoice_send(inv4, 'now', null, array['keiri@sample.example.com'], pdf);
  perform set_config('role', 'postgres', true);
  insert into public.email_messages (organization_id, to_addresses, subject, related_type, related_id, status, sent_at)
  values (beta, array['keiri@sample.example.com'], 'テスト', 'invoice', inv4, 'sent', now());
  update public.invoices set last_send_attempt_at = now() - interval '20 minutes' where id = inv4;
  update public.email_messages set created_at = now() - interval '19 minutes' where related_id = inv4;
  perform set_config('role', 'authenticated', true);

  r := public.recover_stuck_invoice(inv4);
  perform pg_temp.assert(r ->> 'status' = 'sent', '送信成功の記録があれば「送信済み」にする（二重に送らない）');

  perform set_config('role', 'postgres', true);
end;
$$;


-- -----------------------------------------------------------------------------
-- GAS 版フォームとの同等性（新規取引先・敬称・CC・送信タイミング・最近使った順）
-- -----------------------------------------------------------------------------
do $$
declare
  beta uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid; staff_user uuid;
  r jsonb; partner uuid; inv uuid; pdf uuid; term uuid;
  row_ public.invoices%rowtype;
  items jsonb := '[{"name":"改善コンサル費","quantity":1,"unit_price":300000,"tax_rate":10}]'::jsonb;
  blocked boolean;
begin
  raise notice '--- 請求書フォーム: GAS 版と同じ動き ---';

  select m.user_id into owner_user from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;
  select m.user_id into staff_user from public.organization_members m
   where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1;
  select id into term from public.payment_terms where organization_id = beta limit 1;

  insert into public.files (organization_id, provider, bucket, path, filename, mime_type, size_bytes)
  values (beta, 'supabase', 'documents', beta || '/invoices/test2.pdf', 'test2.pdf', 'application/pdf', 1)
  returning id into pdf;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(staff_user);

  r := public.register_partner_for_invoice(beta, '株式会社新規テスト', '経理部', null, '御中', '売上',
         'Billing@New.example.com', array['cc1@new.example.com', ' ', 'CC1@new.example.com'], term);
  perform pg_temp.assert((r ->> 'ok')::boolean and (r ->> 'created')::boolean,
    'member が請求書の画面から新規取引先を登録できる');
  partner := (r ->> 'partner_id')::uuid;

  r := public.register_partner_for_invoice(beta, '株式会社新規テスト', null, null, null, null, null, null, null);
  perform pg_temp.assert((r ->> 'partner_id')::uuid = partner and not (r ->> 'created')::boolean,
    '同じ名前で登録すると既存の取引先を使う（二重登録しない）');

  r := public.register_partner_for_invoice(beta, '宛先不正', null, null, null, null, 'not-an-email', null, null);
  perform pg_temp.assert(r ->> 'reason' = 'invalid_recipient', '宛先メールの形式が不正なら登録しない');

  r := public.register_partner_for_invoice(beta, '敬称不正', null, null, '殿', null, null, null, null);
  perform pg_temp.assert(r ->> 'reason' = 'invalid_honorific', '敬称は 御中／様 のみ');

  r := public.save_invoice(null, partner, current_date, current_date + 30, '予約希望の請求書', null, items,
                           'schedule', null);
  perform pg_temp.assert(r ->> 'reason' = 'send_at_required', '「日時を指定して予約」で日時が空なら保存しない');

  r := public.save_invoice(null, partner, current_date, current_date + 30, '予約希望の請求書', null, items,
                           'schedule', now() + interval '1 day');
  perform pg_temp.assert((r ->> 'ok')::boolean, '予約希望つきで保存できる');
  inv := (r ->> 'invoice_id')::uuid;

  perform set_config('role', 'postgres', true);
  select * into row_ from public.invoices where id = inv;
  perform pg_temp.assert(row_.status = 'pending_approval' and row_.scheduled_at is null,
    '予約希望は「希望」として残るだけで、承認前に予約済みにはならない');
  perform pg_temp.assert(row_.requested_send_mode = 'schedule' and row_.requested_send_at is not null,
    '作成者の希望（送信タイミング・予約日時）を記録する');
  perform pg_temp.assert(row_.recipients = array['billing@new.example.com'] and row_.cc = array['cc1@new.example.com'],
    '宛先と CC の初期値を取引先マスタから取る（重複・空欄は除く）');
  perform pg_temp.assert(row_.bill_to_snapshot ->> 'honorific' = '御中', '取引先の敬称を宛名に凍結する');
  perform pg_temp.assert((select last_used_at is not null from public.partners where id = partner),
    '請求書を作ると取引先の最終利用日が更新される');
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user(owner_user);
  r := public.assign_invoice_number(inv);
  r := public.begin_invoice_send(inv, 'schedule', now() + interval '1 day',
         array['billing@new.example.com'], pdf, array['cc2@new.example.com', 'billing@new.example.com']);
  perform pg_temp.assert((r ->> 'ok')::boolean, '承認者が予約を承認できる');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert((select cc from public.invoices where id = inv) = array['cc2@new.example.com'],
    '承認時に CC を直せる（宛先と重複するものは除く）');

  update public.invoices set status = 'sent', sent_at = now() where id = inv;
  blocked := false;
  begin
    update public.invoices set cc = array['x@example.com'] where id = inv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済みの CC は変更できない');
end;
$$;

-- -----------------------------------------------------------------------------
-- 受領請求書: 「対象外」（請求書ではないメール）の仕分け（017）
--
--   メール転送では請求書以外のメールも 1 件として登録される。
--   それを消さずに一覧から外せること、外したものが会計の記録に化けないことを確かめる。
-- -----------------------------------------------------------------------------

do $$
declare
  beta       uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid;
  staff_user uuid;
  recv       uuid;
  blocked    boolean;
  touched    integer;
begin
  set role postgres;
  select user_id into owner_user from public.organization_members
   where organization_id = beta and role = 'owner' limit 1;
  select user_id into staff_user from public.organization_members
   where organization_id = beta and role = 'member' limit 1;

  -- Webhook が登録したメール（請求書ではない広告メール）を 1 件作る
  insert into public.received_invoices
    (organization_id, source, status, subject, sender_email, inbound_email_id, inbound_attachment_key)
  values (beta, 'inbound_email', 'unconfirmed', '【広告】新サービスのご案内',
          'ad@example.com', 'email_ad_1', 'no-attachment')
  returning id into recv;

  perform set_config('role', 'authenticated', true);
  raise notice '--- 受領請求書: 対象外にする ---';

  -- 理由が空では外せない（なぜ請求書でないと判断したかが残らない）
  perform auth.set_test_user(owner_user);
  blocked := false;
  begin
    update public.received_invoices set dismissed_at = now() where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '理由を書かずに対象外にはできない');

  -- member は外せない（マスタ・会計の操作と同じ扱い）
  perform auth.set_test_user(staff_user);
  update public.received_invoices
     set dismissed_at = now(), dismiss_reason = '請求書ではない'
   where id = recv;
  get diagnostics touched = row_count;
  perform pg_temp.assert(touched = 0, 'member は受領請求書を対象外にできない');

  -- admin 以上なら理由つきで外せる。実行者を DB が記録する
  perform auth.set_test_user(owner_user);
  update public.received_invoices
     set dismissed_at = now(), dismiss_reason = '広告メールのため'
   where id = recv;

  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select dismissed_at is not null
        and dismiss_reason = '広告メールのため'
        and dismissed_by = (select id from public.organization_members
                             where organization_id = beta and user_id = owner_user)
       from public.received_invoices where id = recv),
    '理由つきで対象外にでき、実行者と日時が残る'
  );
  perform pg_temp.assert(
    (select count(*) from public.received_invoices where id = recv) = 1,
    '対象外にしても行は消えない（記録が残る）'
  );
  perform set_config('role', 'authenticated', true);

  -- 対象外のまま確認済にはできない
  blocked := false;
  begin
    update public.received_invoices
       set status = 'confirmed', amount = 10000, due_date = current_date + 30
     where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '対象外のまま確認済にはできない');

  -- 戻せる。戻すと理由と実行者が消える
  update public.received_invoices set dismissed_at = null where id = recv;
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select dismissed_at is null and dismiss_reason is null and dismissed_by is null
       from public.received_invoices where id = recv),
    '対象外から戻すと理由と実行者が消える'
  );
  perform set_config('role', 'authenticated', true);

  -- 戻したあとは通常どおり確認済にできる
  update public.received_invoices
     set status = 'confirmed', amount = 10000, due_date = current_date + 30
   where id = recv;
  perform pg_temp.assert(
    (select status from public.received_invoices where id = recv) = 'confirmed',
    '戻したあとは確認済にできる'
  );

  -- 確認済・支払済は対象外にできない（会計上の記録のため）
  blocked := false;
  begin
    update public.received_invoices
       set dismissed_at = now(), dismiss_reason = 'あとから外す'
     where id = recv;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '確認済の受領請求書は対象外にできない');

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ''
\echo '================================================'
\echo ' 請求書（発行・予約・破棄）と受領の登録に合格しました'
\echo '================================================'


-- =============================================================================
-- 入金と未入金（022）
--
-- 【ここで確かめること】
--   - 送信済みの請求書にだけ入金を記録できる
--   - admin 未満は記録できない
--   - 残額を超える入金と未来日付は断る
--   - 分割入金で残額が正しく減る
--   - 記録した入金は後から書き換えられない（取り消しだけできる）
--   - 取り消した入金は合計に入らない。取り消しは戻せない
--   - 他社の請求書・入金には触れない
-- =============================================================================

do $$
declare
  alpha uuid := (select id from public.organizations where slug = 'alpha');
  beta  uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid; staff_user uuid; alpha_owner_user uuid;
  partner uuid; pdf uuid;
  items jsonb := '[{"name":"業務委託費","quantity":1,"unit_price":100000,"tax_rate":10}]'::jsonb;
  r jsonb;
  paid_inv uuid; draft_inv uuid;
  pay1 uuid; pay2 uuid;
  total_ bigint;
  blocked boolean;
begin
  raise notice '--- 入金: 記録できる条件 ---';

  select m.user_id into owner_user from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;
  select m.user_id into staff_user from public.organization_members m
   where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1;
  select m.user_id into alpha_owner_user from public.organization_members m
   where m.organization_id = alpha and m.role = 'owner' and m.user_id is not null limit 1;

  select id into partner from public.partners
   where organization_id = beta and deleted_at is null order by created_at limit 1;
  select id into pdf from public.files where organization_id = beta limit 1;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  -- 送信済みの請求書を 1 件作る
  r := public.save_invoice(null, partner, current_date, current_date + 30, '入金テスト', null, items);
  paid_inv := (r ->> 'invoice_id')::uuid;
  r := public.assign_invoice_number(paid_inv);
  r := public.begin_invoice_send(paid_inv, 'now', null, array['keiri@sample.example.com'], pdf);
  r := public.finish_invoice_send(paid_inv, true, null);

  perform set_config('role', 'postgres', true);
  select total into total_ from public.invoices where id = paid_inv;
  perform set_config('role', 'authenticated', true);

  -- 送信前の請求書には入金を記録できない
  r := public.save_invoice(null, partner, current_date, current_date + 30, '未送信', null, items);
  draft_inv := (r ->> 'invoice_id')::uuid;
  r := public.record_invoice_payment(draft_inv, current_date, 1000, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'invoice_not_sent',
    '送信前の請求書には入金を記録できない'
  );

  -- 未来の日付は断る。
  -- 「今日」は関数と同じ日本時間で数える。current_date（DB の時間帯 = UTC）を使うと、
  -- 日本時間の 0〜9 時は current_date + 1 が日本時間の今日になり、断られずに失敗する。
  r := public.record_invoice_payment(paid_inv, app.today_jst() + 1, 1000, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'paid_on_in_future',
    '未来の日付の入金は記録できない'
  );

  -- 0 円・マイナスは断る
  r := public.record_invoice_payment(paid_inv, current_date, 0, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'amount_must_be_positive',
    '0 円の入金は記録できない'
  );

  -- 請求額を超える入金は断り、残額を返す
  r := public.record_invoice_payment(paid_inv, current_date, total_ + 1, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'amount_exceeds_outstanding'
      and (r ->> 'remaining')::bigint = total_,
    '請求額を超える入金は断り、残額を知らせる'
  );

  raise notice '--- 入金: 分割して入る ---';

  r := public.record_invoice_payment(paid_inv, current_date, 60000, '振込', '一部入金');
  perform pg_temp.assert((r ->> 'ok')::boolean, '一部入金を記録できる');
  perform pg_temp.assert((r ->> 'remaining')::bigint = total_ - 60000, '残額が請求額から引かれる');
  pay1 := (r ->> 'payment_id')::uuid;

  perform pg_temp.assert(
    (select outstanding from public.v_invoice_receivables where invoice_id = paid_inv) = total_ - 60000,
    '未入金のビューにも残額が出る'
  );

  -- 残りを超える 2 回目は断る
  r := public.record_invoice_payment(paid_inv, current_date, total_ - 60000 + 1, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and (r ->> 'remaining')::bigint = total_ - 60000,
    '2 回目も残額を超えると断る'
  );

  r := public.record_invoice_payment(paid_inv, current_date, total_ - 60000, '振込', null);
  perform pg_temp.assert((r ->> 'ok')::boolean and (r ->> 'remaining')::bigint = 0, '残額ちょうどなら記録できる');
  pay2 := (r ->> 'payment_id')::uuid;

  perform pg_temp.assert(
    (select outstanding from public.v_invoice_receivables where invoice_id = paid_inv) = 0,
    '全額入ると未入金額が 0 になる'
  );
  perform pg_temp.assert(
    (select payment_count from public.v_invoice_receivables where invoice_id = paid_inv) = 2,
    '入金の回数が数えられる'
  );

  raise notice '--- 入金: 記録は書き換えられない ---';

  blocked := false;
  begin
    update public.invoice_payments set amount = 1 where id = pay1;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '記録した入金額は後から書き換えられない');

  blocked := false;
  begin
    update public.invoice_payments set paid_on = current_date - 10 where id = pay1;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '入金日も後から書き換えられない');

  blocked := false;
  begin
    delete from public.invoice_payments where id = pay1;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '入金の記録は削除できない');

  raise notice '--- 入金: 取り消し ---';

  r := public.void_invoice_payment(pay1, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'void_reason_required',
    '理由なしでは取り消せない'
  );

  r := public.void_invoice_payment(pay1, '金額の入力間違い');
  perform pg_temp.assert((r ->> 'ok')::boolean, '理由をつければ取り消せる');

  perform pg_temp.assert(
    (select count(*) from public.invoice_payments where id = pay1) = 1,
    '取り消しても行は消えない（記録が残る）'
  );
  perform pg_temp.assert(
    (select outstanding from public.v_invoice_receivables where invoice_id = paid_inv) = 60000,
    '取り消した入金は合計に入らない（未入金額が戻る）'
  );

  r := public.void_invoice_payment(pay1, 'もう一度');
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'payment_already_voided',
    '取り消し済みの入金は二度取り消せない'
  );

  blocked := false;
  begin
    update public.invoice_payments set voided_at = null, void_reason = null where id = pay1;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '取り消しは元に戻せない');

  -- 取り消したぶんは、もう一度記録できる
  r := public.record_invoice_payment(paid_inv, current_date, 60000, '振込', '記録し直し');
  perform pg_temp.assert((r ->> 'ok')::boolean and (r ->> 'remaining')::bigint = 0,
    '取り消したぶんを正しい内容で記録し直せる');

  raise notice '--- 入金: 権限と組織の分離 ---';

  perform auth.set_test_user(staff_user);
  r := public.record_invoice_payment(paid_inv, current_date, 1, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'insufficient_role',
    'member は入金を記録できない'
  );
  perform pg_temp.assert(
    (select count(*) from public.invoice_payments where invoice_id = paid_inv) = 0,
    '請求書を作るだけの人には、ほかの人の請求書の入金は見えない（請求書と同じ扱い。048）'
  );

  blocked := false;
  begin
    insert into public.invoice_payments (organization_id, invoice_id, paid_on, amount)
    values (beta, paid_inv, current_date, 1);
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, 'member は入金を直接 insert できない');

  perform auth.set_test_user(alpha_owner_user);
  r := public.record_invoice_payment(paid_inv, current_date, 1, null, null);
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'not_a_member',
    'A社の owner は B社の請求書に入金を記録できない'
  );
  perform pg_temp.assert(
    (select count(*) from public.v_invoice_receivables where invoice_id = paid_inv) = 0,
    'A社に B社の未入金は見えない'
  );
  perform pg_temp.assert(
    (select count(*) from public.invoice_payments where invoice_id = paid_inv) = 0,
    'A社に B社の入金は見えない'
  );

  r := public.void_invoice_payment(pay2, '他社の入金を取り消す');
  perform pg_temp.assert(
    not (r ->> 'ok')::boolean and r ->> 'reason' = 'not_a_member',
    'A社の owner は B社の入金を取り消せない'
  );

  raise notice '--- 未入金: ビューの数字 ---';

  perform auth.set_test_user(owner_user);
  perform pg_temp.assert(
    (select paid_total from public.v_invoice_receivables where invoice_id = paid_inv) = total_,
    '入金済みの合計が請求額と一致する'
  );
  perform pg_temp.assert(
    (select count(*) from public.v_invoice_receivables where invoice_id = draft_inv) = 0,
    '送信していない請求書は未入金に出ない'
  );
  perform pg_temp.assert(
    (select outstanding_total from public.v_invoice_receivable_dashboard where organization_id = beta)
      = (select coalesce(sum(outstanding), 0) from public.v_invoice_receivables
          where organization_id = beta and outstanding > 0),
    '会社全体の未入金額が、請求書ごとの合計と一致する'
  );

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ''
\echo '================================================'
\echo ' 入金と未入金（022）に合格しました'
\echo '================================================'


-- =============================================================================
-- 給与明細 / 支払明細書（025）
--
-- 【ここで確かめること】
--   - 合計は行から計算される（引数で渡せない）
--   - 控除が支給を超える明細は作れない
--   - 1 人 1 月 1 枚
--   - 番号は請求書とは別の連番になる
--   - 送信済みは内容を変更できない。破棄して作り直す
--   - 本人は自分の明細だけ見られる。閲覧専用には見えない
--   - member は作れない。他社には見えない
-- =============================================================================

do $$
declare
  beta  uuid := (select id from public.organizations where slug = 'beta');
  alpha uuid := (select id from public.organizations where slug = 'alpha');
  owner_user uuid; staff_user uuid; viewer_user uuid; alpha_owner_user uuid;
  staff_member uuid; owner_member uuid;
  pdf uuid;
  r jsonb;
  slip uuid; slip2 uuid;
  row_ public.payslips%rowtype;
  blocked boolean;
  cnt integer;
  items jsonb := jsonb_build_array(
    jsonb_build_object('section','earning','name','業務委託報酬','amount',330000),
    jsonb_build_object('section','earning','name','立替精算','amount',4080),
    jsonb_build_object('section','deduction','name','源泉徴収税','amount',33693)
  );
begin
  raise notice '--- 明細: 作成と合計 ---';

  select m.user_id, m.id into owner_user, owner_member from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;
  select m.user_id, m.id into staff_user, staff_member from public.organization_members m
   where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1;
  select m.user_id into alpha_owner_user from public.organization_members m
   where m.organization_id = alpha and m.role = 'owner' and m.user_id is not null limit 1;
  select id into pdf from public.files where organization_id = beta limit 1;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  r := public.save_payslip(null, staff_member, 'contract', 2026, 10, '2026-11-25', 'テスト', items);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '管理者は明細を作れる');
  slip := (r ->> 'payslip_id')::uuid;

  perform pg_temp.assert((r ->> 'gross_total')::bigint = 334080, '支給の合計が行から計算される');
  perform pg_temp.assert((r ->> 'deduction_total')::bigint = 33693, '控除の合計が行から計算される');
  perform pg_temp.assert((r ->> 'net_total')::bigint = 300387, '差引支給額は支給 − 控除');

  perform set_config('role', 'postgres', true);
  select * into row_ from public.payslips where id = slip;
  perform pg_temp.assert(row_.status = 'pending_approval', '作成した時点では未送信');
  perform pg_temp.assert(row_.recipient_snapshot ->> 'name' is not null, '宛名を凍結する');
  perform pg_temp.assert(row_.slip_number is null, '作った時点では番号を付けない（034）');
  perform pg_temp.assert(
    (select count(*) from public.payslip_items where payslip_id = slip) = 3,
    '行が 3 つ入る');
  perform set_config('role', 'authenticated', true);


  raise notice '--- 明細: 受け付けない入力 ---';

  r := public.save_payslip(null, owner_member, 'contract', 2026, 10, null, null,
         jsonb_build_array(
           jsonb_build_object('section','earning','name','報酬','amount',1000),
           jsonb_build_object('section','deduction','name','源泉','amount',2000)));
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'deduction_exceeds_gross',
    '控除が支給を超える明細は作れない');

  r := public.save_payslip(null, owner_member, 'contract', 2026, 13, null, null, items);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_month', '13 月は作れない');

  r := public.save_payslip(null, owner_member, 'gift', 2026, 10, null, null, items);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_kind', '知らない種類は作れない');

  r := public.save_payslip(null, owner_member, 'bonus', 2026, 10, '2026-12-10', null, items);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'bonus_disabled',
    '賞与はオプション。会社設定でオンにしていない会社は作れない（036）');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 10, null, null, '[]'::jsonb);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'items_required', '行が無い明細は作れない');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 10, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','','amount',1000)));
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_item', '項目名の無い行は作れない');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 10, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount',-1)));
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_item', 'マイナスの金額は入れられない');

  -- 1 人 1 月 1 枚
  blocked := false;
  begin
    r := public.save_payslip(null, staff_member, 'contract', 2026, 10, null, null, items);
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '同じ人の同じ月の明細は 2 枚作れない');

  raise notice '--- 明細: 直す ---';

  r := public.save_payslip(slip, staff_member, 'contract', 2026, 10, '2026-11-25', '直した',
         jsonb_build_array(
           jsonb_build_object('section','earning','name','業務委託報酬','amount',300000),
           jsonb_build_object('section','deduction','name','源泉徴収税','amount',30630)));
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false) and (r ->> 'net_total')::bigint = 269370,
    '未送信の明細は直せて、合計も計算し直される');
  perform pg_temp.assert(
    (select count(*) from public.payslip_items where payslip_id = slip) = 2,
    '行は入れ替わる（古い行が残らない）');

  raise notice '--- 明細: 送信 ---';

  -- 037: 明細には番号を付けない。番号が無くても送れる
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select slip_number is null from public.payslips where id = slip),
    '明細には番号を付けない（037）');
  perform set_config('role', 'authenticated', true);

  r := public.begin_payslip_send(slip, array['member-b@b.example.com'], null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'pdf_required', 'PDF が無いと送信を始められない');

  r := public.begin_payslip_send(slip, array['not-an-address'], pdf);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_recipient', '宛先の形式を確かめる');

  r := public.begin_payslip_send(slip, '{}'::text[], pdf);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'recipient_required', '宛先が無ければ送信できない');

  r := public.begin_payslip_send(slip, array[' Member-B@b.example.com '], pdf);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '前後の空白と大文字は整えて受け付ける');

  r := public.begin_payslip_send(slip, array['member-b@b.example.com'], pdf);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_sendable', '送信中の明細を二重に送信開始できない');

  r := public.finish_payslip_send(slip, false, 'Resend が 500 を返した');
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '失敗を記録できる');
  perform pg_temp.assert(
    (select status = 'approved' and send_error is not null from public.payslips where id = slip),
    '失敗したら承認済み・未送信に戻る（再送できる）');

  r := public.begin_payslip_send(slip, array['member-b@b.example.com'], pdf);
  r := public.finish_payslip_send(slip, true, null);
  perform pg_temp.assert(
    (select status = 'sent' and sent_at is not null from public.payslips where id = slip),
    '成功したら送信済みになる');

  raise notice '--- 明細: 送信済みは凍結 ---';

  r := public.save_payslip(slip, staff_member, 'contract', 2026, 10, null, null, items);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_editable', '送信済みの明細は直せない');

  blocked := false;
  begin
    update public.payslips set net_total = 1 where id = slip;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済みの明細は金額を直接書き換えられない');

  blocked := false;
  begin
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount)
    values (beta, slip, 99, 'earning', '後から足す', 1);
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済みの明細に行を足せない');

  raise notice '--- 明細: 破棄して作り直す ---';

  r := public.discard_payslip(slip, '金額の誤り');
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '送信済みでも破棄できる');

  r := public.save_payslip(null, staff_member, 'contract', 2026, 10, null, null, items);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false),
    '破棄したあとは同じ月で作り直せる');
  slip2 := (r ->> 'payslip_id')::uuid;

  raise notice '--- 明細: 権限と組織の分離 ---';

  perform auth.set_test_user(staff_user);
  r := public.save_payslip(null, staff_member, 'contract', 2026, 9, null, null, items);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'insufficient_role',
    'member は明細を作れない');

  -- 027: 本人に見せるのは、一度でも送られた明細だけ
  perform pg_temp.assert(
    (select count(*) from public.payslips where id = slip) = 1,
    '本人は送られた自分の明細を見られる（送ったあとで破棄したものも含む）');
  perform pg_temp.assert(
    (select count(*) from public.payslips where id = slip2) = 0,
    '本人には、まだ送られていない明細（作りかけ）は見えない');
  perform pg_temp.assert(
    (select count(*) from public.payslip_items where payslip_id = slip2) = 0,
    '本人には、まだ送られていない明細の行も見えない');

  -- RLS は例外ではなく「対象 0 行」で止める。値が変わっていないことで確かめる
  update public.payslips set net_total = 1 where id = slip2;
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select net_total from public.payslips where id = slip2) = 300387,
    'member は明細を書き換えられない（RLS が 0 行で止める）');
  perform set_config('role', 'authenticated', true);

  perform auth.set_test_user(alpha_owner_user);
  perform pg_temp.assert(
    (select count(*) from public.payslips where id = slip2) = 0,
    'A社の owner に B社の明細は見えない');
  perform pg_temp.assert(
    (select count(*) from public.payslip_items where payslip_id = slip2) = 0,
    'A社の owner に B社の明細の行は見えない');

  r := public.discard_payslip(slip2, '他社から破棄');
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_a_member',
    'A社の owner は B社の明細を破棄できない');

  perform set_config('role', 'postgres', true);
end;
$$;


-- =============================================================================
-- 036: 給与明細書・賞与明細書・支払明細書の書式
-- =============================================================================
do $$
declare
  beta  uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid; owner_member uuid; staff_member uuid;
  r jsonb;
  slip uuid; bonus1 uuid;
  row_ public.payslips%rowtype;
  blocked boolean;
begin
  raise notice '--- 明細の書式（036） ---';

  select m.user_id, m.id into owner_user, owner_member from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;
  select m.id into staff_member from public.organization_members m
   where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1;

  -- 業務委託の方の登録番号・屋号（宛名に凍結される）
  insert into public.member_payroll_profiles (organization_id, member_id, employment_type, registration_number, trade_name)
  values (beta, staff_member, 'contractor', 'T1234567890123', 'スタッフ企画')
  on conflict (organization_id, member_id) do update
     set employment_type = excluded.employment_type,
         registration_number = excluded.registration_number,
         trade_name = excluded.trade_name;

  blocked := false;
  begin
    update public.member_payroll_profiles set registration_number = '1234567890123'
     where organization_id = beta and member_id = staff_member;
  exception when check_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '登録番号は T＋13 桁だけ');

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  -- 業務委託: 税抜の報酬に消費税 10%。立替経費は対象外
  r := public.save_payslip(null, staff_member, 'contract', 2026, 7, '2026-08-25', null,
         jsonb_build_array(
           jsonb_build_object('section','earning','name','業務委託報酬','amount',300001,'taxable',true),
           jsonb_build_object('section','earning','name','立替経費','amount',4080,'taxable',false),
           jsonb_build_object('section','deduction','name','源泉徴収税','amount',30630)),
         '{}'::jsonb, 10);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '業務委託の明細を消費税つきで作れる');
  slip := (r ->> 'payslip_id')::uuid;
  perform pg_temp.assert((r ->> 'consumption_tax')::bigint = 30000,
    '消費税は税抜の報酬の合計 × 10% を 1 回だけ端数処理（300,001 × 10% = 30,000.1 → 30,000）');
  perform pg_temp.assert((r ->> 'gross_total')::bigint = 300001 + 4080 + 30000, '支給の合計 = 行の合計 + 消費税');
  perform pg_temp.assert((r ->> 'net_total')::bigint = 300001 + 4080 + 30000 - 30630, 'お支払額 = 支給の合計 − 控除');

  perform set_config('role', 'postgres', true);
  select * into row_ from public.payslips where id = slip;
  perform pg_temp.assert(row_.taxable_total = 300001, '税の対象（税抜の報酬）だけを taxable_total に持つ');
  perform pg_temp.assert(row_.consumption_tax_rate = 10, '消費税率を持つ');
  perform pg_temp.assert(row_.recipient_snapshot ->> 'registration_number' = 'T1234567890123', '登録番号を宛名に凍結する');
  perform pg_temp.assert(row_.recipient_snapshot ->> 'trade_name' = 'スタッフ企画', '屋号を宛名に凍結する');
  perform pg_temp.assert(
    (select taxable from public.payslip_items where payslip_id = slip and name = '立替経費') = false,
    '行ごとに税の対象かを持つ');
  perform set_config('role', 'authenticated', true);

  r := public.save_payslip(null, owner_member, 'salary', 2026, 7, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount',200000)),
         '{}'::jsonb, 10);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_tax_rate', '消費税率は業務委託だけ');

  r := public.save_payslip(null, staff_member, 'contract', 2026, 6, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','報酬','amount',1000)),
         '{}'::jsonb, 5);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_tax_rate', '消費税率は 10% か 8% だけ');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 7, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount','x')));
  perform pg_temp.assert(false, '数でない金額は通らない（ここには来ない）');
exception when invalid_text_representation then
  perform pg_temp.assert(true, '数でない金額は通らない');
end;
$$;

do $$
declare
  beta  uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid; owner_member uuid;
  r jsonb;
  salary_slip uuid; bonus1 uuid;
  blocked boolean;
begin
  select m.user_id, m.id into owner_user, owner_member from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  -- 給与明細書: 勤怠と非課税の通勤手当
  r := public.save_payslip(null, owner_member, 'salary', 2026, 7, '2026-07-25', null,
         jsonb_build_array(
           jsonb_build_object('section','earning','name','基本給','amount',250000),
           jsonb_build_object('section','earning','name','通勤手当','amount',12000,'taxable',false),
           jsonb_build_object('section','deduction','name','健康保険料','amount',12475)),
         jsonb_build_object('work_days', 20, 'overtime_hours', 12.5), null);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '給与明細書を勤怠つきで作れる');
  salary_slip := (r ->> 'payslip_id')::uuid;
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select attendance ->> 'overtime_hours' = '12.5' and taxable_total = 250000 and consumption_tax = 0
       from public.payslips where id = salary_slip),
    '勤怠を持ち、所得税の対象は非課税の通勤手当を除いた額');
  perform set_config('role', 'authenticated', true);

  r := public.save_payslip(null, owner_member, 'salary', 2026, 8, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount',1000)),
         jsonb_build_object('bonus_days', 1), null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_attendance', '知らない勤怠の項目は入れられない');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 8, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount',1000)),
         jsonb_build_object('work_days', -1), null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_attendance', '勤怠にマイナスは入れられない');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 8, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount',1000)),
         jsonb_build_object('work_days', '20'), null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_attendance', '勤怠は数で入れる');

  r := public.save_payslip(null, owner_member, 'salary', 2026, 8, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','基本給','amount',1000,'taxable','no')));
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_item', '税の対象は true / false で入れる');

  -- 賞与: 会社設定でオンにすると、同じ月の給与とは別に 1 枚作れる
  perform set_config('role', 'postgres', true);
  insert into public.organization_settings (organization_id, key, value)
  values (beta, 'payroll_bonus_enabled', 'true'::jsonb)
  on conflict (organization_id, key) do update set value = excluded.value;
  perform set_config('role', 'authenticated', true);

  r := public.save_payslip(null, owner_member, 'bonus', 2026, 7, '2026-07-10', null,
         jsonb_build_array(jsonb_build_object('section','earning','name','賞与','amount',500000)),
         jsonb_build_object('work_days', 20), null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'invalid_attendance', '賞与明細書に勤怠は入れない');

  r := public.save_payslip(null, owner_member, 'bonus', 2026, 7, '2026-07-10', null,
         jsonb_build_array(jsonb_build_object('section','earning','name','賞与','amount',500000)));
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '同じ月の給与明細とは別に、賞与明細を 1 枚作れる');
  bonus1 := (r ->> 'payslip_id')::uuid;

  blocked := false;
  begin
    r := public.save_payslip(null, owner_member, 'bonus', 2026, 7, '2026-07-20', null,
           jsonb_build_array(jsonb_build_object('section','earning','name','賞与','amount',1000)));
  exception when unique_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '同じ人の同じ月の賞与は 2 枚作れない');

  blocked := false;
  begin
    r := public.save_payslip(null, owner_member, 'contract', 2026, 7, null, null,
           jsonb_build_array(jsonb_build_object('section','earning','name','報酬','amount',1000)));
  exception when unique_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '給与明細と業務委託の明細は、同じ人の同じ月に 2 枚作れない（これまでどおり）');

  -- 送信済みは、足した列も変えられない（037 から番号なしで送信済みになれる）
  perform set_config('role', 'postgres', true);
  update public.payslips set status = 'sent', sent_at = now(), approved_by = owner_member, approved_at = now()
   where id = salary_slip;
  blocked := false;
  begin
    update public.payslips set attendance = '{"work_days": 1}'::jsonb where id = salary_slip;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済みの明細は勤怠を書き換えられない');
  blocked := false;
  begin
    update public.payslips set consumption_tax = 1, consumption_tax_rate = 10 where id = salary_slip;
  exception when others then blocked := true;
  end;
  perform pg_temp.assert(blocked, '送信済みの明細は消費税を書き換えられない');

  delete from public.organization_settings where organization_id = beta and key = 'payroll_bonus_enabled';
end;
$$;


-- =============================================================================
-- 038: 送った給与明細を直して送り直す（訂正版）
-- =============================================================================
do $$
declare
  beta  uuid := (select id from public.organizations where slug = 'beta');
  owner_user uuid; owner_member uuid; staff_user uuid; staff_member uuid;
  r jsonb;
  original uuid; fix1 uuid; fix2 uuid; contract_slip uuid; unsent uuid;
  row_ public.payslips%rowtype;
  blocked boolean;
  items jsonb := jsonb_build_array(
    jsonb_build_object('section','earning','name','基本給','amount',250000),
    jsonb_build_object('section','earning','name','通勤手当','amount',12000,'taxable',false),
    jsonb_build_object('section','deduction','name','所得税','amount',5000));
begin
  raise notice '--- 明細: 訂正版（038） ---';

  select m.user_id, m.id into owner_user, owner_member from public.organization_members m
   where m.organization_id = beta and m.role = 'owner' and m.user_id is not null limit 1;
  select m.user_id, m.id into staff_user, staff_member from public.organization_members m
   where m.organization_id = beta and m.role = 'member' and m.user_id is not null limit 1;

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(owner_user);

  -- 本人（staff）の 2026 年 3 月の給与明細を作って送る
  r := public.save_payslip(null, staff_member, 'salary', 2026, 3, '2026-03-25', null, items,
         jsonb_build_object('work_days', 20), null);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '訂正の試験用の給与明細を作れる');
  original := (r ->> 'payslip_id')::uuid;

  r := public.start_payslip_correction(original);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_correctable', '送る前の明細は訂正版を作らない（そのまま直す）');

  perform set_config('role', 'postgres', true);
  update public.payslips set status = 'sent', sent_at = now() - interval '1 day',
         approved_by = owner_member, approved_at = now()
   where id = original;

  -- 本人は訂正版を作れない
  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(staff_user);
  r := public.start_payslip_correction(original);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'insufficient_role', '本人（member）は訂正版を作れない');

  perform auth.set_test_user(owner_user);
  r := public.start_payslip_correction(original);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '送った給与明細から訂正版を作れる');
  fix1 := (r ->> 'payslip_id')::uuid;

  perform set_config('role', 'postgres', true);
  select * into row_ from public.payslips where id = fix1;
  perform pg_temp.assert(row_.status = 'pending_approval' and row_.corrects_payslip_id = original
                         and row_.sent_at is null and row_.attendance ->> 'work_days' = '20'
                         and row_.gross_total = 262000,
    '訂正版は送信待ちで、元の内容（勤怠・合計）を写している');
  perform pg_temp.assert(
    (select count(*) from public.payslip_items where payslip_id = fix1) = 3
    and (select taxable from public.payslip_items where payslip_id = fix1 and name = '通勤手当') = false,
    '訂正版は元の行（非課税の印も）を写している');
  perform pg_temp.assert(
    (select superseded_by = fix1 and superseded_at is null and status = 'sent' from public.payslips where id = original),
    '元の明細は送信済みのまま、訂正版を指す（訂正中）');
  perform set_config('role', 'authenticated', true);

  r := public.start_payslip_correction(original);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'already_corrected', '1 つの明細に訂正版は 1 つだけ');

  -- 訂正中も、本人には元の明細だけが見える
  perform auth.set_test_user(staff_user);
  perform pg_temp.assert(
    (select count(*) from public.payslips where id in (original, fix1)) = 1,
    '訂正版は送るまで本人に見えない（元の明細は見える）');
  perform auth.set_test_user(owner_user);

  -- 訂正版を直す。元の明細は変わらない
  r := public.save_payslip(fix1, staff_member, 'salary', 2026, 3, '2026-03-25', '通勤手当の誤りを訂正',
         jsonb_build_array(
           jsonb_build_object('section','earning','name','基本給','amount',250000),
           jsonb_build_object('section','earning','name','通勤手当','amount',15000,'taxable',false),
           jsonb_build_object('section','deduction','name','所得税','amount',5000)),
         jsonb_build_object('work_days', 20), null);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '訂正版はふつうの明細と同じく直せる');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert((select gross_total from public.payslips where id = fix1) = 265000, '訂正版の合計が変わる');
  perform pg_temp.assert((select gross_total from public.payslips where id = original) = 262000, '元の明細は変わらない');
  perform set_config('role', 'authenticated', true);

  blocked := false;
  begin
    r := public.save_payslip(fix1, staff_member, 'salary', 2026, 4, '2026-04-25', null, items,
           '{}'::jsonb, null);
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '訂正版は元と違う月に動かせない');

  blocked := false;
  begin
    r := public.save_payslip(null, staff_member, 'salary', 2026, 3, '2026-03-25', null, items);
  exception when unique_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '訂正中も、同じ人の同じ月の給与明細は 1 枚（訂正版がいまの明細）');

  r := public.discard_payslip(original, null);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'has_correction', '訂正版がある元の明細は破棄できない');

  -- 訂正版を送ると、元の明細は「訂正前」になる
  perform set_config('role', 'postgres', true);
  update public.payslips set status = 'sent', sent_at = now(), approved_by = owner_member, approved_at = now()
   where id = fix1;
  perform pg_temp.assert(
    (select superseded_at is not null and status = 'sent' from public.payslips where id = original),
    '訂正版を送ると、元の明細に訂正前になった日時が入る（送信済みのまま残る）');

  blocked := false;
  begin
    update public.payslips set superseded_at = null, gross_total = 1 where id = original;
  exception when restrict_violation then blocked := true;
  end;
  perform pg_temp.assert(blocked, '訂正前の明細も金額は書き換えられない');

  perform set_config('role', 'authenticated', true);
  perform auth.set_test_user(staff_user);
  perform pg_temp.assert(
    (select count(*) from public.payslips where id in (original, fix1)) = 2,
    '訂正版を送ると、本人には訂正前と訂正版の両方が見える');
  perform auth.set_test_user(owner_user);

  -- 訂正版をさらに訂正し、やめる（破棄）と、1 つ前の訂正版が「いまの明細」に戻る
  r := public.start_payslip_correction(fix1);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '訂正版をさらに訂正できる');
  fix2 := (r ->> 'payslip_id')::uuid;
  r := public.discard_payslip(fix2, null);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false) and (r ->> 'original_id')::uuid = fix1,
    '作りかけの訂正版は破棄（削除）できる');
  perform set_config('role', 'postgres', true);
  perform pg_temp.assert(
    (select superseded_by is null and superseded_at is null from public.payslips where id = fix1),
    '訂正版を破棄すると、元の明細が「いまの明細」に戻る');
  perform pg_temp.assert(
    (select superseded_by = fix1 and superseded_at is not null from public.payslips where id = original),
    'その前の訂正（訂正前の明細）はそのまま');
  perform set_config('role', 'authenticated', true);

  r := public.start_payslip_correction(fix1);
  perform pg_temp.assert(coalesce((r ->> 'ok')::boolean, false), '破棄したあとは、また訂正版を作れる');

  -- 支払明細書（業務委託）は訂正版を作らない
  r := public.save_payslip(null, staff_member, 'contract', 2026, 2, null, null,
         jsonb_build_array(jsonb_build_object('section','earning','name','報酬','amount',1000)));
  contract_slip := (r ->> 'payslip_id')::uuid;
  perform set_config('role', 'postgres', true);
  update public.payslips set status = 'sent', sent_at = now(), approved_by = owner_member, approved_at = now()
   where id = contract_slip;
  perform set_config('role', 'authenticated', true);
  r := public.start_payslip_correction(contract_slip);
  perform pg_temp.assert(coalesce(r ->> 'reason', '') = 'not_correctable_kind', '支払明細書は訂正版を作らない（破棄して作り直す）');

  perform set_config('role', 'postgres', true);
end;
$$;

\echo ''
\echo '================================================'
\echo ' 給与明細 / 支払明細書（025）に合格しました'
\echo '================================================'

-- 付けた役職を外す
do $$
declare
  beta uuid := (select id from public.organizations where slug = 'beta');
begin
  update public.organization_members set custom_role_id = null
   where organization_id = beta
     and custom_role_id in (select id from public.organization_roles where organization_id = beta and name = '検証: 請求書担当');
  delete from public.organization_roles where organization_id = beta and name = '検証: 請求書担当';
end;
$$;
