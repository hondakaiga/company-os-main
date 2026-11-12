-- =============================================================================
-- 048. 請求書・受け取った請求書・取引先を、権限のある人だけに見せる（2026-11-12。ADR 0033）
--
-- 【利用者の指示 2026-11-12】
--   「給与明細・請求書は、オーナー以外には見えないようにしたい」
--   「請求書・取引先・受け取った請求書の一覧が、役職に関係なくメンバー全員に見えてしまいます。
--    この一覧を、オーナー（または権限を付けた役職）以外には見えないようにしてほしいです」
--
-- 1. 役職の無いメンバーの既定から「請求書を作る」「受け取った請求書を登録する」を外す
--    （標準のメンバーは経費の申請と実績の登録だけ。請求書を任せる人には役職で付ける）
-- 2. 見える範囲（RLS）
--      請求書（明細・入金も）   … 全員分を見る人。作る人は自分が作った分だけ
--      受け取った請求書         … 確認・支払済にする人。登録する人は自分が登録した分だけ
--      取引先・支払条件         … 取引先を直す・請求書・受け取った請求書・経費の全員分に関わる人
--      実績のクライアント名     … 実績を登録する人は関数 app.list_performance_clients で名前だけ（取引先の詳細は見せない）
--      AI の読み取り記録        … 会社設定を扱う人だけ（アプリは秘密キーでしか読まない）
-- 3. 添付ファイル（files と Storage）は、紐づく行（領収書・請求書・受け取った請求書・給与明細・
--    源泉徴収票）が見える人と、置いた本人だけに見せる。
--    これまでは会社のメンバーなら誰でも files の行（場所）を読めた。給与明細の PDF もその 1 つ。
--    領収書（receipts）も、経費が見える人だけにする（経費は本人と全員分を見る人）。
-- 4. 請求書の修正（app.save_invoice）: 全員分を見られない人は、自分が作った請求書だけ
--
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 既定: メンバーは経費の申請と実績の登録だけ
-- -----------------------------------------------------------------------------

create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」と集計は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all', 'report.export')
      then role in ('viewer', 'admin', 'owner')
    -- 標準のメンバーが作れるのは、経費と実績だけ（048。請求書は役職で付ける）
    when cap in ('expense.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    -- 会社設定と給与（明細・全員分・人ごとの設定・年末調整）はオーナーだけ（045）
    when cap in ('organization.manage', 'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end')
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- 取引先・支払条件を見てよいか（取引先を選ぶ・名前を出す画面を使う人）
create or replace function app.can_see_partners(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.has_capability(org, 'master.partners')
      or app.has_capability(org, 'invoice.create')
      or app.has_capability(org, 'invoice.view_all')
      or app.has_capability(org, 'received_invoice.create')
      or app.has_capability(org, 'received_invoice.manage')
      or app.has_capability(org, 'expense.view_all');
$$;

revoke execute on function app.can_see_partners(uuid) from public;
grant execute on function app.can_see_partners(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 見える範囲
-- -----------------------------------------------------------------------------

-- 請求書: 全員分を見る人。作る人は自分が作った分だけ
drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated
  using (
    (select app.has_capability(organization_id, 'invoice.view_all'))
    or ((select app.has_capability(organization_id, 'invoice.create')) and created_by = (select auth.uid()))
  );

-- 明細・入金は、請求書が見える人だけ（請求書の RLS がそのまま効く）
drop policy if exists invoice_items_select on public.invoice_items;
create policy invoice_items_select on public.invoice_items
  for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_items.invoice_id));

drop policy if exists invoice_payments_select on public.invoice_payments;
create policy invoice_payments_select on public.invoice_payments
  for select to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_payments.invoice_id));

-- そのファイルを置いたのが呼び出した本人か（領収書・受け取った請求書に付けるときの確認）。
-- files の RLS は領収書・受け取った請求書を見に行くため、付ける側のポリシーから files を直接読むと
-- ポリシーが循環する。ここは秘密の権限で files を読み、置いた人だけを比べる
create or replace function app.file_uploaded_by_me(target_file_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.files f
     where f.id = target_file_id
       and f.uploaded_by = auth.uid()
       and app.is_member(f.organization_id)
  );
$$;

revoke execute on function app.file_uploaded_by_me(uuid) from public;
grant execute on function app.file_uploaded_by_me(uuid) to authenticated;

-- 受け取った請求書: 登録した人を残す（これまでの行は空。メールで届いたものも空）
alter table public.received_invoices
  add column if not exists created_by uuid references public.users (id) default auth.uid();

drop policy if exists received_invoices_select on public.received_invoices;
create policy received_invoices_select on public.received_invoices
  for select to authenticated
  using (
    (select app.has_capability(organization_id, 'received_invoice.manage'))
    or ((select app.has_capability(organization_id, 'received_invoice.create')) and created_by = (select auth.uid()))
  );

-- 登録は本人の名前で、本人が置いたファイルだけを付けられる
drop policy if exists received_invoices_insert on public.received_invoices;
create policy received_invoices_insert on public.received_invoices
  for insert to authenticated
  with check (
    (select app.has_capability(organization_id, 'received_invoice.create'))
    and status = 'unconfirmed'
    and source = 'upload'
    and created_by = (select auth.uid())
    and (file_id is null or app.file_uploaded_by_me(file_id))
  );

-- 取引先・支払条件
drop policy if exists partners_select on public.partners;
create policy partners_select on public.partners
  for select to authenticated
  using ((select app.can_see_partners(organization_id)));

drop policy if exists payment_terms_select on public.payment_terms;
create policy payment_terms_select on public.payment_terms
  for select to authenticated
  using ((select app.can_see_partners(organization_id)));

-- AI の読み取り記録（アプリは秘密キーで読み書きする。画面・API からは会社設定を扱う人だけ）
drop policy if exists ai_reviews_select on public.ai_reviews;
create policy ai_reviews_select on public.ai_reviews
  for select to authenticated
  using ((select app.has_capability(organization_id, 'organization.manage')));

-- 実績のクライアント（取引先の名前だけ）。実績を登録する人・全員分を見る人に
create or replace function app.list_performance_clients(target_organization_id uuid)
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id, p.name
    from public.partners p
   where p.organization_id = target_organization_id
     and p.deleted_at is null
     and (app.has_capability(target_organization_id, 'performance.create')
          or app.has_capability(target_organization_id, 'performance.view_all')
          or app.can_see_partners(target_organization_id))
   order by p.last_used_at desc nulls last, p.name;
$$;

revoke execute on function app.list_performance_clients(uuid) from public;
grant execute on function app.list_performance_clients(uuid) to authenticated;

create or replace function public.list_performance_clients(target_organization_id uuid)
returns table (id uuid, name text)
language sql
stable
set search_path = public, pg_temp
as $$
  select * from app.list_performance_clients(target_organization_id);
$$;

revoke execute on function public.list_performance_clients(uuid) from public;
grant execute on function public.list_performance_clients(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 添付ファイル
-- -----------------------------------------------------------------------------

-- 領収書: 経費が見える人（本人・全員分を見る人）と、置いた本人
drop policy if exists receipts_select on public.receipts;
create policy receipts_select on public.receipts
  for select to authenticated
  using (
    created_by = (select auth.uid())
    or exists (select 1 from public.expenses e where e.id = receipts.expense_id)
  );

-- 領収書に付けられるのは、自分で置いたファイルだけ（他人のファイルの番号を付けて読む、をさせない）
drop policy if exists receipts_insert on public.receipts;
create policy receipts_insert on public.receipts
  for insert to authenticated
  with check (
    (select app.has_capability(organization_id, 'expense.create'))
    and app.file_uploaded_by_me(file_id)
    and (thumbnail_file_id is null or app.file_uploaded_by_me(thumbnail_file_id))
  );

-- files: 置いた本人と、紐づく行が見える人だけ（それぞれの表の RLS がそのまま効く）
drop policy if exists files_select on public.files;
create policy files_select on public.files
  for select to authenticated
  using (
    (select app.is_member(organization_id))
    and (
      uploaded_by = (select auth.uid())
      or exists (select 1 from public.receipts r where r.file_id = files.id or r.thumbnail_file_id = files.id)
      or exists (select 1 from public.invoices i where i.pdf_file_id = files.id)
      or exists (select 1 from public.received_invoices ri where ri.file_id = files.id)
      or exists (select 1 from public.payslips ps where ps.pdf_file_id = files.id)
      or exists (select 1 from public.withholding_slip_deliveries w where w.file_id = files.id)
    )
  );

create index if not exists files_path_idx on public.files (bucket, path) where path is not null;
create index if not exists receipts_file_idx on public.receipts (file_id);
create index if not exists receipts_thumbnail_file_idx on public.receipts (thumbnail_file_id) where thumbnail_file_id is not null;
create index if not exists invoices_pdf_file_idx on public.invoices (pdf_file_id) where pdf_file_id is not null;
create index if not exists received_invoices_file_idx on public.received_invoices (file_id) where file_id is not null;
create index if not exists payslips_pdf_file_idx on public.payslips (pdf_file_id) where pdf_file_id is not null;
create index if not exists withholding_slip_deliveries_file_idx on public.withholding_slip_deliveries (file_id);

-- Storage の書類（documents）: files の行が見える人と、置いた本人だけ（storage スキーマがある Supabase だけ）
do $$
declare
  owner_expr text;
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage スキーマがないため、ストレージの閲覧ポリシーの置き換えをスキップします（Supabase 以外の環境）';
    return;
  end if;
  -- 置いた人の列は、新しい Storage では owner_id（text）、古いものでは owner（uuid）
  if exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'objects' and column_name = 'owner_id') then
    owner_expr := 'owner_id = (select auth.uid()::text)';
  else
    owner_expr := 'owner = (select auth.uid())';
  end if;
  begin
    execute $sql$drop policy if exists documents_select on storage.objects$sql$;
    execute format($sql$
      create policy documents_select on storage.objects
        for select to authenticated
        using (
          bucket_id = 'documents'
          and (select app.is_member(((storage.foldername(name))[1])::uuid))
          and (
            %s
            or exists (select 1 from public.files f where f.bucket = 'documents' and f.path = objects.name)
          )
        )
    $sql$, owner_expr);
    raise notice 'ok  ストレージの閲覧ポリシー（048）';
  exception when others then
    raise warning 'ストレージの閲覧ポリシーを置き換えられませんでした: %（管理画面の Storage から、上の条件で作り直してください）', sqlerrm;
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. 請求書の修正: 全員分を見られない人は、自分が作った請求書だけ
--    （本文はすべての migration を流した状態の定義そのまま。見える範囲の確認だけを足している）
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.save_invoice(target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date, target_subject text, target_note text, target_items jsonb, target_send_mode text DEFAULT 'now'::text, target_send_at timestamp with time zone DEFAULT NULL::timestamp with time zone, target_bank_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  p            public.partners%rowtype;
  inv          public.invoices%rowtype;
  actor_id     uuid;
  actor_role   app.member_role;
  item         jsonb;
  line_no      integer := 0;
  q            numeric;
  price        bigint;
  rate         integer;
  item_name    text;
  prefix       text;
  rounding     text;
  seq          integer;
  number_text  text;
  snapshot     jsonb;
  bank         public.bank_accounts%rowtype;
  bank_json    jsonb;
  bank_id      uuid;
  default_to   text[];
  default_cc   text[];
  send_mode    text := coalesce(nullif(btrim(coalesce(target_send_mode, '')), ''), 'now');
  send_at      timestamptz;
  b10 bigint; b8 bigint; b0 bigint; t10 bigint; t8 bigint;
begin
  -- ── 取引先と呼び出し元 ────────────────────────────────────
  select * into p from public.partners where id = target_partner_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'partner_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(p.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(p.organization_id, 'invoice.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 入力の検査 ──────────────────────────────────────────
  if target_subject is null or btrim(target_subject) = '' then
    return jsonb_build_object('ok', false, 'reason', 'subject_required');
  end if;
  if target_issue_date is null or target_due_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_items is null or jsonb_typeof(target_items) <> 'array'
     or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if send_mode not in ('now', 'schedule') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_mode');
  end if;
  -- 「日時を指定して予約」なのに日時が無ければ受け付けない（GAS 版は黙って今すぐ扱いにしていた）
  if send_mode = 'schedule' and target_send_at is null then
    return jsonb_build_object('ok', false, 'reason', 'send_at_required');
  end if;
  send_at := case when send_mode = 'schedule' then target_send_at else null end;

  if jsonb_array_length(target_items) > 200 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  for item in select * from jsonb_array_elements(target_items) loop
    line_no := line_no + 1;
    begin
      item_name := btrim(item ->> 'name');
      q     := (item ->> 'quantity')::numeric;
      price := (item ->> 'unit_price')::bigint;
      rate  := coalesce((item ->> 'tax_rate')::integer, 10);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', line_no);
    end;

    if item_name is null or item_name = '' or q is null or price is null
       or q <= 0 or q <> round(q, 3) or rate not in (0, 8, 10) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', line_no);
    end if;
  end loop;

  -- ── 会社設定 ────────────────────────────────────────────
  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = p.organization_id and key = 'invoice_number_prefix'), 'INV')
    into prefix;
  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = p.organization_id and key = 'tax_round'), 'round')
    into rounding;

  if prefix !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_prefix');
  end if;
  if rounding not in ('ceil', 'floor', 'round') then
    rounding := 'round';
  end if;

  -- ── 振込先 ──────────────────────────────────────────────
  --   請求書ごとに選ぶ。指定が無ければ既定の口座を使う。
  --   どの口座で請求したかは取引の記録そのものなので、
  --   選んだ口座の内容を bank_snapshot として請求書に凍結する。
  --   口座を後から編集・削除しても、過去の請求書の振込先は変わらない。
  if target_bank_account_id is not null then
    select * into bank from public.bank_accounts
     where id = target_bank_account_id
       and organization_id = p.organization_id
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'bank_account_not_found');
    end if;
  end if;

  -- 宛名は保存時点で凍結する。後で取引先マスタが変わっても請求書は変わらない。
  snapshot := jsonb_build_object(
    'name', p.name,
    'department', p.department,
    'contact_name', p.contact_name,
    'honorific', p.honorific,
    'email', p.email,
    'postal_code', p.postal_code,
    'address', p.address
  );
  default_to := case when p.email is null or btrim(p.email) = '' then '{}'::text[]
                     else array[btrim(p.email)] end;
  default_cc := coalesce(p.cc_emails, '{}'::text[]);

  -- ── 新規：番号はまだ付けない（承認するときに付ける。034） ──────────
  if target_invoice_id is null then
    if target_bank_account_id is null then
      select * into bank from public.bank_accounts
       where organization_id = p.organization_id and deleted_at is null
       order by is_default desc, sort_order, created_at
       limit 1;
    end if;
    bank_id   := bank.id;
    bank_json := app.bank_snapshot(bank);

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, bank_account_id, bank_snapshot,
      recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, null, null, extract(year from target_issue_date)::integer,
      p.id, snapshot, bank_id, bank_json,
      default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号（付いていれば）は据え置き、承認・予約・PDF は取り消す ─
  else
    select * into inv from public.invoices where id = target_invoice_id for update;
    if not found or inv.organization_id <> p.organization_id then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    -- 全員分を見られない人は、自分が作った請求書だけを直せる（048。見えない請求書は無いものとして扱う）
    if not app.has_capability(p.organization_id, 'invoice.view_all') and inv.created_by is distinct from auth.uid() then
      return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
    end if;
    if inv.status not in ('pending_approval', 'approved', 'scheduled') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'current_status', inv.status);
    end if;
    -- 承認後の修正は承認者だけが行える（承認を取り消すことになるため）
    if inv.status <> 'pending_approval' and not app.has_capability(p.organization_id, 'invoice.send') then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
    end if;

    -- 振込先の指定が無く、すでに凍結済みの振込先があるなら、それを動かさない。
    -- 「件名を直しただけで振込先が既定に戻っていた」を防ぐ。
    if target_bank_account_id is null and inv.bank_snapshot is not null then
      bank_id   := inv.bank_account_id;
      bank_json := inv.bank_snapshot;
    else
      if target_bank_account_id is null then
        select * into bank from public.bank_accounts
         where organization_id = p.organization_id and deleted_at is null
         order by is_default desc, sort_order, created_at
         limit 1;
      end if;
      bank_id   := bank.id;
      bank_json := app.bank_snapshot(bank);
    end if;

    update public.invoices
       set partner_id       = p.id,
           bill_to_snapshot = snapshot,
           bank_account_id  = bank_id,
           bank_snapshot    = bank_json,
           recipients       = case when inv.partner_id = p.id then inv.recipients else default_to end,
           cc               = case when inv.partner_id = p.id then inv.cc else default_cc end,
           requested_send_mode = send_mode,
           requested_send_at   = send_at,
           issue_date       = target_issue_date,
           issue_year       = case when inv.invoice_number is null
                                   then extract(year from target_issue_date)::integer
                                   else inv.issue_year end,
           due_date         = target_due_date,
           subject          = btrim(target_subject),
           note             = nullif(btrim(coalesce(target_note, '')), ''),
           status           = 'pending_approval',
           approved_by      = null,
           approved_at      = null,
           scheduled_at     = null,
           pdf_file_id      = null,
           send_error       = null,
           tax_round        = rounding,
           updated_by       = auth.uid()
     where id = inv.id
    returning * into inv;

    delete from public.invoice_items where invoice_id = inv.id;
  end if;

  -- 取引先一覧を「最近使った順」に並べるため（GAS 版の 最終利用日）
  update public.partners set last_used_at = now() where id = p.id;

  -- ── 明細を入れて、金額を計算する ─────────────────────────
  line_no := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    line_no := line_no + 1;
    q     := (item ->> 'quantity')::numeric;
    price := (item ->> 'unit_price')::bigint;
    rate  := coalesce((item ->> 'tax_rate')::integer, 10);

    insert into public.invoice_items
      (organization_id, invoice_id, line_no, name, quantity, unit_price, tax_rate, line_amount)
    values
      (inv.organization_id, inv.id, line_no, btrim(item ->> 'name'), q, price, rate,
       floor(q * price)::bigint);
  end loop;

  select coalesce(sum(line_amount) filter (where tax_rate = 10), 0),
         coalesce(sum(line_amount) filter (where tax_rate = 8), 0),
         coalesce(sum(line_amount) filter (where tax_rate = 0), 0)
    into b10, b8, b0
    from public.invoice_items
   where invoice_id = inv.id;

  -- 税率ごとに 1 回だけ端数処理する（行ごとに計算して合算しない）
  t10 := app.round_div(b10 * 10, 100, rounding);
  t8  := app.round_div(b8 * 8, 100, rounding);

  update public.invoices
     set subtotal_10 = b10, tax_10 = t10,
         subtotal_8 = b8, tax_8 = t8,
         subtotal_exempt = b0,
         total = b10 + b8 + b0 + t10 + t8
   where id = inv.id;

  return jsonb_build_object(
    'ok', true,
    'invoice_id', inv.id,
    'invoice_number', inv.invoice_number,
    'total', b10 + b8 + b0 + t10 + t8,
    'created', target_invoice_id is null
  );
end;
$function$;
