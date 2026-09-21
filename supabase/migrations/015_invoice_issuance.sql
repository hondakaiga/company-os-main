-- =============================================================================
-- 015_invoice_issuance.sql
--   請求書の作成・承認・送信・破棄と、受領請求書の手動登録
--
-- 【設計の記録】 docs/decisions/0007-invoice-issuance-and-receiving.md
--
-- 【金額は DB が計算する（要件 6-1 絶対要件 4）】
--   app.save_invoice() は明細（品目・数量・単価・税率）だけを受け取り、
--   行金額・税率ごとの税抜合計・税額・総額をここで計算して保存する。
--   RPC は authenticated に公開されるため、画面側で計算した金額を受け取ると
--   API を直接叩いて金額を偽れてしまう。
--
--   計算規則は modules/invoices/domain/tax.ts と同じ:
--     行金額   = floor(数量 × 単価)
--     税額     = 税率ごとの税抜合計 × 税率 を、税率ごとに 1 回だけ端数処理
--     端数処理 = 会社設定 tax_round（ceil / floor / round = 四捨五入）
--   両者の一致は supabase/test-harness/040_assert_acceptance.sql で確認する。
--
-- 【二重送信の防止（要件 6-1 絶対要件 5）】
--   送信の開始は「状態が送信待ちのときだけ sending にする」条件付き更新で行う。
--   同時に 2 回押されても、sending を取れるのは 1 回だけ。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 列の追加
-- -----------------------------------------------------------------------------

alter table public.invoices
  add column if not exists recipients text[] not null default '{}',
  add column if not exists cc text[] not null default '{}',
  -- 作成者が希望した送信タイミング（GAS 版フォームの「送信タイミング」「予約日時」）。
  -- 希望にすぎない。実際に送る・予約するのは承認者が承認したときだけ（要件 6-1 絶対要件 2）。
  add column if not exists requested_send_mode text not null default 'now',
  add column if not exists requested_send_at timestamptz,
  add column if not exists send_error text,
  add column if not exists send_attempts integer not null default 0,
  add column if not exists last_send_attempt_at timestamptz;

comment on column public.invoices.recipients is
  '送信先メールアドレス。取引先マスタから初期値を取り、承認時に画面で修正できる（要件 6-1）。';
do $$
begin
  alter table public.invoices add constraint invoices_requested_send_mode_check
    check (requested_send_mode in ('now', 'schedule'));
exception when duplicate_object then null;
end $$;

comment on column public.invoices.cc is
  'CC の送信先。取引先マスタの CC を初期値にし、承認時に画面で修正できる（GAS 版の CC 列を継承）。';

-- 取引先: 敬称・CC・最終利用日（GAS 版の customers シートの列を継承）
alter table public.partners
  add column if not exists honorific text,
  add column if not exists cc_emails text[] not null default '{}',
  add column if not exists last_used_at timestamptz;

do $$
begin
  alter table public.partners add constraint partners_honorific_check
    check (honorific is null or honorific in ('御中', '様'));
exception when duplicate_object then null;
end $$;

comment on column public.partners.honorific is
  '宛名の一番下の行に付ける敬称（御中／様）。未設定なら担当者名には様、会社・部署には御中を付ける。';
comment on column public.partners.last_used_at is
  '最後に請求書を作った日時。請求書フォームの取引先一覧を、最近使った順に並べるために使う。';

comment on column public.invoices.send_error is
  '直近の送信失敗の内容。再送に成功すると消える。';

alter table public.received_invoices
  add column if not exists sender_email text,
  add column if not exists subject text,
  add column if not exists ai_confidence numeric(4, 3);

comment on column public.received_invoices.ai_confidence is
  'AI 読み取りの確信度（0〜1）。低いものは画面で要確認として示す。値は確定値ではない。';

-- -----------------------------------------------------------------------------
-- 2. 送信済みの不変性に宛先を加える
-- -----------------------------------------------------------------------------

create or replace function app.guard_invoice_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'sent' then
    if new.invoice_number  is distinct from old.invoice_number
    or new.partner_id      is distinct from old.partner_id
    or new.bill_to_snapshot is distinct from old.bill_to_snapshot
    or new.issue_date      is distinct from old.issue_date
    or new.due_date        is distinct from old.due_date
    or new.subject         is distinct from old.subject
    or new.total           is distinct from old.total
    or new.subtotal_10     is distinct from old.subtotal_10
    or new.tax_10          is distinct from old.tax_10
    or new.subtotal_8      is distinct from old.subtotal_8
    or new.tax_8           is distinct from old.tax_8
    or new.subtotal_exempt is distinct from old.subtotal_exempt
    or new.pdf_file_id     is distinct from old.pdf_file_id
    or new.recipients      is distinct from old.recipients
    or new.cc              is distinct from old.cc
    or new.status          is distinct from old.status then
      raise exception
        'invoice % has been sent and cannot be modified; issue a correction with a new number instead',
        old.invoice_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 破棄済みの請求書は復活させない（番号を再利用させない）
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'invoice % has been discarded and cannot be reactivated', old.invoice_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. 端数処理（modules/shared/domain/integer-math.ts の divideAndRound と同じ規則）
-- -----------------------------------------------------------------------------

create or replace function app.round_div(n numeric, d integer, mode text)
returns bigint
language sql
immutable
as $$
  select case mode
    when 'floor' then floor(n / d)
    when 'ceil'  then ceil(n / d)
    -- round-half-up: 0.5 は常に大きい方へ（-0.5 → 0）
    else floor(n / d + 0.5)
  end::bigint;
$$;

comment on function app.round_div is
  'n / d を ceil / floor / round(half-up) で丸める。TypeScript の divideAndRound と一致させること。';

-- -----------------------------------------------------------------------------
-- 4. 呼び出し元の確認（共通）
-- -----------------------------------------------------------------------------

create or replace function app.current_member(org uuid)
returns table (member_id uuid, member_role app.member_role)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id, m.role
    from public.organization_members m
   where m.organization_id = org
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;
$$;

revoke execute on function app.current_member(uuid) from public, anon;

-- -----------------------------------------------------------------------------
-- 5. 作成・修正
-- -----------------------------------------------------------------------------

-- 引数を増やす前の版が残っていると、同名の関数が 2 つになり呼び出しが曖昧になる。先に消す。
drop function if exists public.save_invoice(uuid, uuid, date, date, text, text, jsonb);
drop function if exists app.save_invoice(uuid, uuid, date, date, text, text, jsonb);
drop function if exists public.begin_invoice_send(uuid, text, timestamptz, text[], uuid);
drop function if exists app.begin_invoice_send(uuid, text, timestamptz, text[], uuid);

create or replace function app.save_invoice(
  target_invoice_id uuid,
  target_partner_id uuid,
  target_issue_date date,
  target_due_date   date,
  target_subject    text,
  target_note       text,
  target_items      jsonb,
  target_send_mode  text        default 'now',
  target_send_at    timestamptz default null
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

  -- ── 新規：採番して作る ────────────────────────────────────
  if target_invoice_id is null then
    seq := app.next_invoice_sequence(p.organization_id, extract(year from target_issue_date)::integer);
    number_text := prefix || '-' || extract(year from target_issue_date)::integer || '-' || lpad(seq::text, 4, '0');

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, number_text, seq, extract(year from target_issue_date)::integer,
      p.id, snapshot, default_to, default_cc, send_mode, send_at,
      target_issue_date, target_due_date, btrim(target_subject),
      nullif(btrim(coalesce(target_note, '')), ''), 'pending_approval', rounding,
      auth.uid(), auth.uid()
    )
    returning * into inv;

  -- ── 修正：番号は据え置き、承認・予約・PDF は取り消す ─────────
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

    update public.invoices
       set partner_id       = p.id,
           bill_to_snapshot = snapshot,
           recipients       = case when inv.partner_id = p.id then inv.recipients else default_to end,
           cc               = case when inv.partner_id = p.id then inv.cc else default_cc end,
           requested_send_mode = send_mode,
           requested_send_at   = send_at,
           issue_date       = target_issue_date,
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
  '請求書を作成・修正する。金額は明細から DB が計算する。新規作成時に採番し、修正しても番号は変えない。';

-- -----------------------------------------------------------------------------
-- 6. 送信の開始（即時送信・予約承認）
-- -----------------------------------------------------------------------------

create or replace function app.begin_invoice_send(
  target_invoice_id   uuid,
  send_mode           text,
  target_scheduled_at timestamptz,
  target_recipients   text[],
  target_pdf_file_id  uuid,
  target_cc           text[] default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  addr       text;
  cleaned    text[] := '{}';
  cleaned_cc text[] := '{}';
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  -- 送信・予約承認は admin 以上（要件 4-3）
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 送信待ち（承認前）か、送信に失敗して再送を待っているものだけ
  if inv.status not in ('pending_approval', 'approved') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable', 'current_status', inv.status);
  end if;

  foreach addr in array coalesce(target_recipients, '{}') loop
    addr := btrim(addr);
    if addr = '' then continue; end if;
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', addr);
    end if;
    cleaned := cleaned || lower(addr);
  end loop;

  if array_length(cleaned, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'recipient_required');
  end if;
  if array_length(cleaned, 1) > 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  foreach addr in array coalesce(target_cc, '{}') loop
    addr := btrim(addr);
    if addr = '' then continue; end if;
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', addr);
    end if;
    if not (lower(addr) = any(cleaned)) and not (lower(addr) = any(cleaned_cc)) then
      cleaned_cc := cleaned_cc || lower(addr);
    end if;
  end loop;
  if coalesce(array_length(cleaned_cc, 1), 0) > 10 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  -- 送る PDF は承認者が見たもの。同じ組織のファイルでなければならない。
  if target_pdf_file_id is null or not exists (
    select 1 from public.files f
     where f.id = target_pdf_file_id and f.organization_id = inv.organization_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'pdf_required');
  end if;

  if send_mode = 'now' then
    update public.invoices
       set status               = 'sending',
           recipients           = cleaned,
           cc                   = cleaned_cc,
           pdf_file_id          = target_pdf_file_id,
           approved_by          = coalesce(approved_by, actor_id),
           approved_at          = coalesce(approved_at, now()),
           scheduled_at         = null,
           send_attempts        = send_attempts + 1,
           last_send_attempt_at = now(),
           updated_by           = auth.uid()
     where id = inv.id;

  elsif send_mode = 'schedule' then
    if target_scheduled_at is null or target_scheduled_at <= now() + interval '1 minute' then
      return jsonb_build_object('ok', false, 'reason', 'schedule_in_past');
    end if;

    update public.invoices
       set status       = 'scheduled',
           recipients   = cleaned,
           cc           = cleaned_cc,
           pdf_file_id  = target_pdf_file_id,
           approved_by  = actor_id,
           approved_at  = now(),
           scheduled_at = target_scheduled_at,
           updated_by   = auth.uid()
     where id = inv.id;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_mode');
  end if;

  return jsonb_build_object(
    'ok', true,
    'invoice_id', inv.id,
    'invoice_number', inv.invoice_number,
    'organization_id', inv.organization_id,
    'mode', send_mode,
    'recipients', to_jsonb(cleaned),
    'cc', to_jsonb(cleaned_cc),
    'actor_member_id', actor_id
  );
end;
$$;

comment on function app.begin_invoice_send is
  '送信を開始する（即時: sending / 予約: scheduled）。条件付き更新なので二重に開始されない。';

-- -----------------------------------------------------------------------------
-- 7. 送信の結果を記録する
--   利用者の操作（即時送信）からは authenticated で、
--   予約送信の Cron からは service_role で呼ばれる。
-- -----------------------------------------------------------------------------

create or replace function app.finish_invoice_send(
  target_invoice_id uuid,
  succeeded         boolean,
  failure_message   text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  -- auth.uid() が無いのは service_role（Cron）だけ。利用者なら admin 以上を要求する。
  if auth.uid() is not null then
    select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
    if actor_id is null or app.role_rank(actor_role) < app.role_rank('admin') then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
    end if;
  end if;

  if inv.status <> 'sending' then
    return jsonb_build_object('ok', false, 'reason', 'not_sending', 'current_status', inv.status);
  end if;

  if succeeded then
    update public.invoices
       set status     = 'sent',
           sent_at    = now(),
           sent_by    = coalesce(actor_id, inv.approved_by),
           send_error = null
     where id = inv.id;
  else
    -- 失敗したら「承認済み・未送信」に戻し、画面から再送できるようにする（要件 7-4）
    update public.invoices
       set status     = 'approved',
           send_error = left(coalesce(failure_message, '送信に失敗しました'), 1000)
     where id = inv.id;
  end if;

  return jsonb_build_object('ok', true, 'status', case when succeeded then 'sent' else 'approved' end);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. 予約送信の対象を取る（Cron / service_role 専用）
-- -----------------------------------------------------------------------------

create or replace function app.claim_due_invoices(max_count integer default 20)
returns table (invoice_id uuid, organization_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  update public.invoices i
     set status               = 'sending',
         send_attempts        = i.send_attempts + 1,
         last_send_attempt_at = now()
   where i.id in (
     select c.id
       from public.invoices c
      where c.status = 'scheduled'
        -- 予約は承認済みでなければ成立しない（制約でも保証しているが、ここでも確認する）
        and c.approved_at is not null
        and c.scheduled_at <= now()
      order by c.scheduled_at
      limit max_count
      for update skip locked
   )
  returning i.id, i.organization_id;
end;
$$;

comment on function app.claim_due_invoices is
  '予約時刻を過ぎた請求書を sending にして返す。複数の Cron が重なっても同じ請求書を二度取らない。';

-- -----------------------------------------------------------------------------
-- 9. 破棄
-- -----------------------------------------------------------------------------

create or replace function app.discard_invoice(target_invoice_id uuid, reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  if inv.status in ('sent', 'sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable', 'current_status', inv.status);
  end if;

  -- admin 以上、または承認前の請求書を作った本人
  if app.role_rank(actor_role) < app.role_rank('admin')
     and not (inv.status = 'pending_approval' and inv.created_by = auth.uid()) then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  update public.invoices
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         scheduled_at   = null,
         updated_by     = auth.uid()
   where id = inv.id;

  return jsonb_build_object('ok', true, 'invoice_number', inv.invoice_number);
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. 権限と公開用の入口
--   PostgREST は public スキーマの関数だけを RPC として公開する。
-- -----------------------------------------------------------------------------

revoke execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) from public, anon;
revoke execute on function app.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) from public, anon;
revoke execute on function app.finish_invoice_send(uuid, boolean, text) from public, anon;
revoke execute on function app.discard_invoice(uuid, text) from public, anon;
revoke execute on function app.claim_due_invoices(integer) from public, anon, authenticated;

grant execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) to authenticated;
grant execute on function app.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) to authenticated;
grant execute on function app.finish_invoice_send(uuid, boolean, text) to authenticated;
grant execute on function app.discard_invoice(uuid, text) to authenticated;
grant execute on function app.current_member(uuid) to authenticated;

create or replace function public.save_invoice(
  target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date,
  target_subject text, target_note text, target_items jsonb,
  target_send_mode text default 'now', target_send_at timestamptz default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_invoice(target_invoice_id, target_partner_id, target_issue_date, target_due_date,
                          target_subject, target_note, target_items, target_send_mode, target_send_at);
$$;

create or replace function public.begin_invoice_send(
  target_invoice_id uuid, send_mode text, target_scheduled_at timestamptz,
  target_recipients text[], target_pdf_file_id uuid, target_cc text[] default '{}'
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.begin_invoice_send(target_invoice_id, send_mode, target_scheduled_at,
                                target_recipients, target_pdf_file_id, target_cc);
$$;

create or replace function public.finish_invoice_send(
  target_invoice_id uuid, succeeded boolean, failure_message text
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.finish_invoice_send(target_invoice_id, succeeded, failure_message);
$$;

create or replace function public.discard_invoice(target_invoice_id uuid, reason text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.discard_invoice(target_invoice_id, reason);
$$;

create or replace function public.claim_due_invoices(max_count integer default 20)
returns table (invoice_id uuid, organization_id uuid)
language sql security invoker set search_path = public, pg_temp as $$
  select * from app.claim_due_invoices(max_count);
$$;

revoke execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) from public, anon;
revoke execute on function public.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) from public, anon;
revoke execute on function public.finish_invoice_send(uuid, boolean, text) from public, anon;
revoke execute on function public.discard_invoice(uuid, text) from public, anon;
revoke execute on function public.claim_due_invoices(integer) from public, anon, authenticated;

grant execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz) to authenticated;
grant execute on function public.begin_invoice_send(uuid, text, timestamptz, text[], uuid, text[]) to authenticated;
grant execute on function public.finish_invoice_send(uuid, boolean, text) to authenticated;
grant execute on function public.discard_invoice(uuid, text) to authenticated;

-- 予約送信の対象取得は Cron（service_role）だけが行う。
-- ローカルの検証環境には service_role が無いため、存在するときだけ付与する。
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function app.claim_due_invoices(integer) to service_role';
    execute 'grant execute on function public.claim_due_invoices(integer) to service_role';
    execute 'grant execute on function app.finish_invoice_send(uuid, boolean, text) to service_role';
    execute 'grant execute on function public.finish_invoice_send(uuid, boolean, text) to service_role';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 11. 請求書への直接の書き込みを閉じる
--
--   008 では送信前の請求書を member が直接 UPDATE できた。
--   そのままでは PostgREST から total を書き換えられ、
--   「金額は明細からシステムが計算する」（絶対要件 4）が守れない。
--   書き込みはすべて上の関数（security definer）を経由させる。
--   閲覧（SELECT）は従来どおり RLS で組織内に限って許可する。
-- -----------------------------------------------------------------------------

revoke insert, update on public.invoices      from authenticated;
revoke insert, update on public.invoice_items from authenticated;

-- -----------------------------------------------------------------------------
-- 12. 受領請求書を画面から登録できるようにする
--   メール転送（Webhook）は service_role で登録する。
--   郵送・手渡しの請求書は、メンバーが画面から PDF・画像をアップロードして登録する。
-- -----------------------------------------------------------------------------

grant insert on public.received_invoices to authenticated;

drop policy if exists received_invoices_insert on public.received_invoices;
create policy received_invoices_insert on public.received_invoices
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'member'))
    and status = 'unconfirmed'
    and source = 'upload'
  );

-- -----------------------------------------------------------------------------
-- 13. 「送信中」のまま止まった請求書を戻す
--
--   メールを送ってから結果を書き込むまでの間にサーバーが止まると、
--   請求書は「送信中」のまま残る。送れたかどうかは送信記録（email_messages）で判断する。
--     - この送信の開始後に「送信成功」の記録がある → 送信済みにする
--     - 記録がない → 承認済み・未送信に戻し、画面から再送できるようにする
--   送信中の請求書を誤って戻さないよう、開始から 10 分経ったものだけを対象にする。
-- -----------------------------------------------------------------------------

create or replace function app.recover_stuck_invoice(target_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv        public.invoices%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  delivered  boolean;
begin
  select * into inv from public.invoices where id = target_invoice_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(inv.organization_id);
  if actor_id is null or app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sending' then
    return jsonb_build_object('ok', false, 'reason', 'not_sending', 'current_status', inv.status);
  end if;

  if inv.last_send_attempt_at is not null and inv.last_send_attempt_at > now() - interval '10 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'still_sending');
  end if;

  select exists (
    select 1 from public.email_messages e
     where e.organization_id = inv.organization_id
       and e.related_type = 'invoice'
       and e.related_id = inv.id
       and e.status = 'sent'
       and e.created_at >= coalesce(inv.last_send_attempt_at, inv.approved_at, inv.created_at)
  ) into delivered;

  if delivered then
    update public.invoices
       set status = 'sent', sent_at = now(), sent_by = actor_id, send_error = null
     where id = inv.id;
  else
    update public.invoices
       set status = 'approved',
           send_error = '送信の途中で処理が止まりました。送信記録に成功の記録がないため、未送信として戻しました。'
     where id = inv.id;
  end if;

  return jsonb_build_object('ok', true, 'status', case when delivered then 'sent' else 'approved' end);
end;
$$;

revoke execute on function app.recover_stuck_invoice(uuid) from public, anon;
grant execute on function app.recover_stuck_invoice(uuid) to authenticated;

create or replace function public.recover_stuck_invoice(target_invoice_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.recover_stuck_invoice(target_invoice_id);
$$;

revoke execute on function public.recover_stuck_invoice(uuid) from public, anon;
grant execute on function public.recover_stuck_invoice(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 14. 受領請求書の状態遷移を守る（要件 6-8）
--
--   未確認 → 確認済 → 支払済 の順にしか進めない。
--     - 確認した人と日時は DB が記録する（画面から偽れない）
--     - 確認済を未確認に戻すことはできる（確認の取り消し）。支払済は戻せない
--     - 確認済・支払済の金額や取引先は変えられない。直すときは未確認に戻す
--     - 受信経路・原本ファイル・原メールはいつでも変えられない（電子帳簿保存法）
-- -----------------------------------------------------------------------------

create or replace function app.guard_received_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
begin
  if new.organization_id is distinct from old.organization_id
     or new.source      is distinct from old.source
     or new.file_id     is distinct from old.file_id
     or new.raw_email   is distinct from old.raw_email
     or new.received_at is distinct from old.received_at
     or new.sender_email is distinct from old.sender_email
     or new.inbound_email_id is distinct from old.inbound_email_id
     or new.inbound_attachment_key is distinct from old.inbound_attachment_key then
    raise exception '受領請求書の受信記録と原本は変更できません';
  end if;

  if old.status = 'paid' then
    if new.status <> 'paid'
       or (to_jsonb(new) - array['note', 'updated_at', 'updated_by'])
          is distinct from (to_jsonb(old) - array['note', 'updated_at', 'updated_by']) then
      raise exception '支払済の受領請求書は変更できません（備考のみ変更できます）';
    end if;
    new.updated_by := auth.uid();
    return new;
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'unconfirmed' and new.status = 'confirmed') or
      (old.status = 'confirmed'   and new.status = 'paid') or
      (old.status = 'confirmed'   and new.status = 'unconfirmed')
    ) then
      raise exception '受領請求書の状態を % から % には変更できません', old.status, new.status;
    end if;
  end if;

  -- 確認済のまま内容を変えることはできない（確認した内容と記録が食い違う）
  if old.status = 'confirmed' and new.status in ('confirmed', 'paid')
     and (new.partner_id         is distinct from old.partner_id
       or new.amount             is distinct from old.amount
       or new.issue_date         is distinct from old.issue_date
       or new.due_date           is distinct from old.due_date
       or new.invoice_number_raw is distinct from old.invoice_number_raw
       or new.issuer_name_raw    is distinct from old.issuer_name_raw) then
    raise exception '確認済の内容は変更できません。「確認を取り消す」で未確認に戻してから修正してください';
  end if;

  if new.status = 'confirmed' and old.status = 'unconfirmed' then
    if new.amount is null or new.amount <= 0 or new.due_date is null then
      raise exception '金額と支払期日を入力してから確認済にしてください';
    end if;
    select member_id into actor_id from app.current_member(new.organization_id);
    new.confirmed_by := actor_id;
    new.confirmed_at := now();
  elsif new.status = 'unconfirmed' then
    new.confirmed_by := null;
    new.confirmed_at := null;
  elsif new.status = 'confirmed' then
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  elsif new.status = 'paid' then
    if new.paid_on is null then
      raise exception '支払日を入力してください';
    end if;
    new.confirmed_by := old.confirmed_by;
    new.confirmed_at := old.confirmed_at;
  end if;

  if new.status <> 'paid' then
    new.paid_on := null;
    new.payment_method := null;
  end if;

  new.updated_by := auth.uid();
  return new;
end;
$$;

drop trigger if exists received_invoices_guard on public.received_invoices;
create trigger received_invoices_guard
  before update on public.received_invoices
  for each row execute function app.guard_received_invoice();

-- 画面からの登録でも、確認者・支払日を先に埋めさせない
create or replace function app.guard_received_invoice_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    new.confirmed_by := null;
    new.confirmed_at := null;
    new.paid_on := null;
    new.payment_method := null;
    new.raw_email := null;
    new.inbound_email_id := null;
    new.inbound_attachment_key := null;
    new.received_at := now();
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists received_invoices_guard_insert on public.received_invoices;
create trigger received_invoices_guard_insert
  before insert on public.received_invoices
  for each row execute function app.guard_received_invoice_insert();

-- -----------------------------------------------------------------------------
-- 15. 受信したメールの重複取り込みを防ぐ
--   Resend は Webhook を再送することがある。同じメールの同じ添付は 1 回だけ登録する。
-- -----------------------------------------------------------------------------

alter table public.received_invoices
  add column if not exists inbound_email_id text,
  add column if not exists inbound_attachment_key text;

comment on column public.received_invoices.inbound_email_id is
  'Resend の受信メール ID。Webhook の再送で二重登録しないために使う。';

create unique index if not exists received_invoices_inbound_unique
  on public.received_invoices (organization_id, inbound_email_id, inbound_attachment_key)
  where inbound_email_id is not null;

-- -----------------------------------------------------------------------------
-- 16. 請求書の作成画面から新しい取引先を登録する（GAS 版フォームの「＋ 新規取引先」）
--
--   取引先マスタへの直接の登録は admin 以上（003 の RLS）。
--   GAS 版では請求書を作る人が新規取引先をその場で登録できたため、
--   この関数に限って member 以上に許す。登録できるのは請求先（is_customer）としてだけで、
--   既存の取引先を書き換えることはできない。同じ名前の取引先があればそれを返す。
-- -----------------------------------------------------------------------------

create or replace function app.register_partner_for_invoice(
  target_organization_id uuid,
  partner_name           text,
  partner_department     text,
  partner_contact_name   text,
  partner_honorific      text,
  partner_category       text,
  partner_email          text,
  partner_cc             text[],
  partner_payment_term_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id   uuid;
  actor_role app.member_role;
  found_id   uuid;
  new_id     uuid;
  addr       text;
  cleaned_cc text[] := '{}';
  clean_name text := btrim(coalesce(partner_name, ''));
  clean_mail text := nullif(lower(btrim(coalesce(partner_email, ''))), '');
begin
  select member_id, member_role into actor_id, actor_role from app.current_member(target_organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if clean_name = '' then
    return jsonb_build_object('ok', false, 'reason', 'partner_name_required');
  end if;

  -- 同じ名前の取引先がすでにあれば、それを使う（二重登録しない）
  select id into found_id from public.partners
   where organization_id = target_organization_id and name = clean_name and deleted_at is null;
  if found_id is not null then
    return jsonb_build_object('ok', true, 'partner_id', found_id, 'created', false);
  end if;

  if clean_mail is not null and clean_mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', clean_mail);
  end if;

  foreach addr in array coalesce(partner_cc, '{}') loop
    addr := lower(btrim(addr));
    if addr = '' then continue; end if;
    if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', addr);
    end if;
    if not (addr = any(cleaned_cc)) then cleaned_cc := cleaned_cc || addr; end if;
  end loop;

  if partner_honorific is not null and btrim(partner_honorific) <> ''
     and btrim(partner_honorific) not in ('御中', '様') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_honorific');
  end if;

  if partner_payment_term_id is not null and not exists (
    select 1 from public.payment_terms t
     where t.id = partner_payment_term_id and t.organization_id = target_organization_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_payment_term');
  end if;

  insert into public.partners (
    organization_id, name, department, contact_name, honorific, category,
    email, cc_emails, payment_term_id, is_customer, created_by, updated_by
  ) values (
    target_organization_id, clean_name,
    nullif(btrim(coalesce(partner_department, '')), ''),
    nullif(btrim(coalesce(partner_contact_name, '')), ''),
    nullif(btrim(coalesce(partner_honorific, '')), ''),
    nullif(btrim(coalesce(partner_category, '')), ''),
    clean_mail, cleaned_cc, partner_payment_term_id, true, auth.uid(), auth.uid()
  )
  returning id into new_id;

  return jsonb_build_object('ok', true, 'partner_id', new_id, 'created', true);
end;
$$;

comment on function app.register_partner_for_invoice is
  '請求書の作成画面から請求先を新規登録する（member 以上）。同名があればそれを返す。';

revoke execute on function app.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) from public, anon;
grant execute on function app.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) to authenticated;

create or replace function public.register_partner_for_invoice(
  target_organization_id uuid, partner_name text, partner_department text, partner_contact_name text,
  partner_honorific text, partner_category text, partner_email text, partner_cc text[],
  partner_payment_term_id uuid
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.register_partner_for_invoice(target_organization_id, partner_name, partner_department,
    partner_contact_name, partner_honorific, partner_category, partner_email, partner_cc,
    partner_payment_term_id);
$$;

revoke execute on function public.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) from public, anon;
grant execute on function public.register_partner_for_invoice(uuid, text, text, text, text, text, text, text[], uuid) to authenticated;
