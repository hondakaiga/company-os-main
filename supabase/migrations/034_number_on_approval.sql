-- =============================================================================
-- 034. 番号は下書きのあいだは付けず、承認（送信）するときに付ける
--
-- 【利用者の指示 2026-10-25】
--   「ミスで作成しても番号を消去できない」「下書き段階であれば番号も削除したい」
--
-- 【法律の決まりではない】
--   請求書番号はインボイス制度の記載事項ではなく、連番・欠番の決まりもない。給与明細の番号も同じ。
--   守るべきは「発行（送信）したものを消さない・書き換えない」こと（電子帳簿保存法）。
--   これまで作成した時点で採番していたため、作りかけを破棄すると欠番になっていた。
--
-- 【変えること】
--   - 請求書: 作成・修正では番号を付けない。承認者が送信・予約するとき（PDF を作る直前）に
--     app.assign_invoice_number で付ける。一度付いた番号は変わらない（修正で承認が外れても据え置き）
--   - 給与明細: 同じく、送るとき（PDF を作る直前）に app.assign_payslip_number で付ける
--   - 番号の無い作りかけを破棄すると、番号を使っていないので欠番にならない（画面では「削除」）
--   - 承認・送信中・送信済みは必ず番号を持つ（CHECK）。付いた番号は書き換えられない（トリガ）
--   - すでに番号の付いている作りかけは、そのまま（番号を外すと別の番号と取り違えるため）
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 番号を空にできるようにし、送る段階では必ず持たせる
-- -----------------------------------------------------------------------------

alter table public.invoices alter column invoice_number drop not null;
alter table public.invoices alter column sequence_number drop not null;

alter table public.invoices drop constraint if exists invoices_number_when_issued;
alter table public.invoices
  add constraint invoices_number_when_issued check (
    (invoice_number is null) = (sequence_number is null)
    and (invoice_number is not null or status in ('draft', 'pending_approval', 'discarded'))
  );

alter table public.payslips alter column slip_number drop not null;
alter table public.payslips alter column sequence_number drop not null;

alter table public.payslips drop constraint if exists payslips_number_when_issued;
alter table public.payslips
  add constraint payslips_number_when_issued check (
    (slip_number is null) = (sequence_number is null)
    and (slip_number is not null or status in ('draft', 'pending_approval', 'discarded'))
  );

comment on column public.invoices.invoice_number is
  '請求書番号。承認者が送信・予約するときに付ける（034）。作りかけ（送信待ち）は空のことがある。一度付いたら変わらない。';
comment on column public.payslips.slip_number is
  '明細番号。送るときに付ける（034）。作りかけは空のことがある。一度付いたら変わらない。';

-- 付いた番号は書き換えも、空に戻すこともできない
create or replace function app.guard_document_number()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'invoices' then
    if old.invoice_number is not null
       and (new.invoice_number is distinct from old.invoice_number
            or new.sequence_number is distinct from old.sequence_number
            or new.issue_year is distinct from old.issue_year) then
      raise exception 'invoice number % cannot be changed once assigned', old.invoice_number
        using errcode = 'restrict_violation';
    end if;
  else
    if old.slip_number is not null
       and (new.slip_number is distinct from old.slip_number
            or new.sequence_number is distinct from old.sequence_number
            or new.issue_year is distinct from old.issue_year) then
      raise exception 'payslip number % cannot be changed once assigned', old.slip_number
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists invoices_guard_number on public.invoices;
create trigger invoices_guard_number
  before update on public.invoices
  for each row execute function app.guard_document_number();

drop trigger if exists payslips_guard_number on public.payslips;
create trigger payslips_guard_number
  before update on public.payslips
  for each row execute function app.guard_document_number();

comment on function app.next_invoice_sequence is
  '連番を 1 つ払い出す。承認（送信）するときに呼ぶ（034）。払い出した番号は、送信後に破棄しても欠番にせず破棄済みとして残す。';

-- -----------------------------------------------------------------------------
-- 2. 作成・修正（番号を付けない版に置き換え）
-- -----------------------------------------------------------------------------

create or replace function app.save_invoice(
  target_invoice_id uuid,
  target_partner_id uuid,
  target_issue_date date,
  target_due_date   date,
  target_subject    text,
  target_note       text,
  target_items      jsonb,
  target_send_mode  text        default 'now',
  target_send_at    timestamptz default null,
  target_bank_account_id uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  if app.role_rank(actor_role) < app.role_rank('member') then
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
    if inv.status not in ('pending_approval', 'approved', 'scheduled') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'current_status', inv.status);
    end if;
    -- 承認後の修正は承認者だけが行える（承認を取り消すことになるため）
    if inv.status <> 'pending_approval' and app.role_rank(actor_role) < app.role_rank('admin') then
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
$$;

comment on function app.save_invoice is
  '請求書を作成・修正する。金額は明細から DB が計算する。番号は付けない（承認するときに assign_invoice_number で付ける。034）。振込先は保存時点の内容を凍結する。';

create or replace function app.save_payslip(
  target_payslip_id uuid,
  target_member_id  uuid,
  target_kind       text,
  target_year       integer,
  target_month      integer,
  target_pay_date   date,
  target_note       text,
  target_items      jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m           public.organization_members%rowtype;
  org         uuid;
  actor_id    uuid;
  actor_role  app.member_role;
  slip        public.payslips%rowtype;
  kind_       app.payslip_kind;
  item        jsonb;
  idx         integer := 0;
  section_    app.payslip_section;
  name_       text;
  amount_     bigint;
  gross       bigint := 0;
  deduction   bigint := 0;
  prefix      text;
  seq         integer;
  number_     text;
  new_id      uuid;
  created     boolean := false;
begin
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_kind not in ('salary', 'contract') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;
  kind_ := target_kind::app.payslip_kind;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  if jsonb_typeof(target_items) <> 'array' or jsonb_array_length(target_items) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'items_required');
  end if;
  if jsonb_array_length(target_items) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_items');
  end if;

  -- 行の検査と合計。ここで初めて金額が決まる
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;

    if (item ->> 'section') not in ('earning', 'deduction') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;
    section_ := (item ->> 'section')::app.payslip_section;

    name_ := nullif(btrim(coalesce(item ->> 'name', '')), '');
    if name_ is null then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    amount_ := (item ->> 'amount')::bigint;
    if amount_ is null or amount_ < 0 then
      return jsonb_build_object('ok', false, 'reason', 'invalid_item', 'line_no', idx);
    end if;

    if section_ = 'earning' then gross := gross + amount_;
    else deduction := deduction + amount_;
    end if;
  end loop;

  if deduction > gross then
    return jsonb_build_object('ok', false, 'reason', 'deduction_exceeds_gross',
                              'gross', gross, 'deduction', deduction);
  end if;

  -- ── 既存を直す ────────────────────────────────────────────
  if target_payslip_id is not null then
    select * into slip from public.payslips
     where id = target_payslip_id and organization_id = org
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
    end if;
    if slip.status not in ('draft', 'pending_approval') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable',
                                'current_status', slip.status::text);
    end if;

    update public.payslips
       set member_id       = target_member_id,
           kind            = kind_,
           year            = target_year,
           month           = target_month,
           issue_year      = case when slip.slip_number is null then target_year else slip.issue_year end,
           pay_date        = target_pay_date,
           recipient_snapshot = jsonb_build_object(
             'name', coalesce(m.display_name, m.invited_email),
             'email', m.invited_email,
             'employee_code', m.employee_code
           ),
           gross_total     = gross,
           deduction_total = deduction,
           net_total       = gross - deduction,
           note            = nullif(btrim(coalesce(target_note, '')), ''),
           recipients      = case when array_length(slip.recipients, 1) is null
                                  then array[m.invited_email] else slip.recipients end,
           status          = 'pending_approval',
           updated_by      = auth.uid()
     where id = slip.id;

    new_id  := slip.id;
    number_ := slip.slip_number;

    delete from public.payslip_items where payslip_id = slip.id;
  else
    -- ── 新しく作る（番号はまだ付けない。送るときに付ける。034） ──────
    created := true;
    number_ := null;

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total, note, recipients,
      status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      null, null, target_year,
      jsonb_build_object(
        'name', coalesce(m.display_name, m.invited_email),
        'email', m.invited_email,
        'employee_code', m.employee_code
      ),
      gross, deduction, gross - deduction,
      nullif(btrim(coalesce(target_note, '')), ''),
      array[m.invited_email],
      'pending_approval', auth.uid(), auth.uid()
    )
    returning id into new_id;
  end if;

  -- 行を入れ直す
  idx := 0;
  for item in select * from jsonb_array_elements(target_items) loop
    idx := idx + 1;
    insert into public.payslip_items (organization_id, payslip_id, line_no, section, name, amount)
    values (
      org, new_id, idx,
      (item ->> 'section')::app.payslip_section,
      btrim(item ->> 'name'),
      (item ->> 'amount')::bigint
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'payslip_id', new_id,
    'slip_number', number_,
    'created', created,
    'gross_total', gross,
    'deduction_total', deduction,
    'net_total', gross - deduction
  );
end;
$$;

comment on function app.save_payslip is
  '給与明細／支払明細書を保存する（admin 以上）。合計は行から計算し、引数では受け取らない。番号は付けない（送るときに assign_payslip_number で付ける。034）。';

-- -----------------------------------------------------------------------------
-- 3. 番号を付ける（承認者が送信・予約するとき。PDF を作る直前に呼ぶ）
--   すでに付いていればその番号を返す（何度呼んでも 1 つしか使わない）。
-- -----------------------------------------------------------------------------

create or replace function app.assign_invoice_number(target_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  prefix     text;
  year_      integer;
  seq        integer;
  number_    text;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  -- 番号を付けるのは送信・予約の承認と同じ人（admin 以上）
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.invoice_number is not null then
    return jsonb_build_object('ok', true, 'invoice_number', inv.invoice_number, 'assigned', false);
  end if;

  if inv.status not in ('draft', 'pending_approval') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', inv.status);
  end if;

  select coalesce((select value #>> '{}' from public.organization_settings
                    where organization_id = inv.organization_id and key = 'invoice_number_prefix'), 'INV')
    into prefix;
  if prefix !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_prefix');
  end if;

  year_ := extract(year from inv.issue_date)::integer;
  seq := app.next_invoice_sequence(inv.organization_id, year_);
  number_ := prefix || '-' || year_ || '-' || lpad(seq::text, 4, '0');

  update public.invoices
     set invoice_number  = number_,
         sequence_number = seq,
         issue_year      = year_,
         updated_by      = auth.uid()
   where id = inv.id;

  return jsonb_build_object('ok', true, 'invoice_number', number_, 'assigned', true);
end;
$$;

comment on function app.assign_invoice_number is
  '請求書に番号を付ける（034）。admin 以上。付いていればその番号を返す。送信・予約の PDF を作る直前に呼ぶ。';

create or replace function public.assign_invoice_number(target_invoice_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.assign_invoice_number(target_invoice_id);
$$;

revoke execute on function app.assign_invoice_number(uuid) from public, anon;
revoke execute on function public.assign_invoice_number(uuid) from public, anon;
grant execute on function app.assign_invoice_number(uuid) to authenticated;
grant execute on function public.assign_invoice_number(uuid) to authenticated;

create or replace function app.assign_payslip_number(target_payslip_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  prefix     text;
  seq        integer;
  number_    text;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.slip_number is not null then
    return jsonb_build_object('ok', true, 'slip_number', slip.slip_number, 'assigned', false);
  end if;

  if slip.status not in ('draft', 'pending_approval') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', slip.status::text);
  end if;

  select coalesce(value #>> '{}', 'PAY') into prefix
    from public.organization_settings
   where organization_id = slip.organization_id and key = 'payslip_number_prefix';
  prefix := coalesce(nullif(btrim(coalesce(prefix, '')), ''), 'PAY');

  seq := app.next_invoice_sequence(slip.organization_id, slip.year, 'payslip');
  number_ := prefix || '-' || slip.year::text || '-' || lpad(seq::text, 4, '0');

  update public.payslips
     set slip_number     = number_,
         sequence_number = seq,
         issue_year      = slip.year,
         updated_by      = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'slip_number', number_, 'assigned', true);
end;
$$;

comment on function app.assign_payslip_number is
  '給与明細に番号を付ける（034）。admin 以上。付いていればその番号を返す。送る PDF を作る直前に呼ぶ。';

create or replace function public.assign_payslip_number(target_payslip_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.assign_payslip_number(target_payslip_id);
$$;

revoke execute on function app.assign_payslip_number(uuid) from public, anon;
revoke execute on function public.assign_payslip_number(uuid) from public, anon;
grant execute on function app.assign_payslip_number(uuid) to authenticated;
grant execute on function public.assign_payslip_number(uuid) to authenticated;
