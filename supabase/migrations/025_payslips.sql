-- =============================================================================
-- 025. 給与明細 / 支払明細書
--
-- 【請求書と別の表にする理由】
--   「請求書の中に」という依頼だが、請求書の表はそのままでは使えない。
--   請求書は partner_id が必須で、宛名を凍結し、インボイス制度の必須項目を
--   検査し、承認と送信の状態機械がその前提で組まれている。
--   相手が取引先ではなくメンバーで、必須項目も税の扱いも違うものを
--   同じ表に押し込むと、両方の検査が互いの邪魔をする。
--
--   使い回すのは土台だけにする。
--     ・採番（invoice_counters は doc_type を持つ設計になっている）
--     ・会社情報の読み込みと PDF の日本語フォント
--     ・ファイルの保存とメール送付の仕組み
--
-- 【雇用と業務委託を 1 つの形で扱う】
--   先方には雇用（給与明細）と業務委託（支払明細書）の両方がいる。
--   どちらも「支給の行」と「控除の行」を並べ、差引支給額を出す形は同じ。
--   業務委託の源泉徴収税は控除の行、雇用の社会保険料も控除の行である。
--   違うのは表題と言葉づかいだけなので、kind で切り替える。
--
-- 【金額は明細から計算する】
--   行の金額は手入力だが、合計を人が入力する経路は作らない。
--   請求書と同じく、合計は DB が行から計算する。
--   合計だけ直せると、行と合わない明細が作れてしまう。
--
-- 【送ったものは変えられない】
--   給与の誤送信は影響が大きい。送信済みの明細は内容を変更できず、
--   直すときは破棄して新しい番号で作り直す（請求書と同じ考え方）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 種類と状態
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'payslip_kind') then
    create type app.payslip_kind as enum ('salary', 'contract');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'payslip_status') then
    create type app.payslip_status as enum (
      'draft',            -- 下書き
      'pending_approval', -- 送信待ち（承認前）
      'approved',         -- 承認済み・未送信
      'sending',          -- 送信中
      'sent',             -- 送信済み
      'discarded'         -- 破棄
    );
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'payslip_section') then
    create type app.payslip_section as enum ('earning', 'deduction');
  end if;
end;
$$;

comment on type app.payslip_kind is
  'salary = 雇用（給与明細）、contract = 業務委託（支払明細書）。表題と言葉づかいだけが変わる。';


-- -----------------------------------------------------------------------------
-- 2. 明細の本体
-- -----------------------------------------------------------------------------

create table if not exists public.payslips (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  kind            app.payslip_kind not null,

  -- 対象の月。1 人 1 月 1 枚にそろえる
  year            integer not null,
  month           integer not null,
  pay_date        date,

  slip_number     text not null,
  sequence_number integer not null,
  issue_year      integer not null,

  -- 渡した時点の宛名を凍結する。表示名を後で変えても明細は変わらない
  recipient_snapshot jsonb not null,

  -- 金額はすべて明細の行から計算した結果。人が入力する経路を作らない
  gross_total     bigint not null default 0,
  deduction_total bigint not null default 0,
  net_total       bigint not null default 0,

  status          app.payslip_status not null default 'draft',
  note            text,

  recipients      text[] not null default '{}',
  pdf_file_id     uuid references public.files (id),

  approved_by     uuid references public.organization_members (id),
  approved_at     timestamptz,
  sent_at         timestamptz,
  sent_by         uuid references public.organization_members (id),
  send_error      text,
  send_attempts   integer not null default 0,
  last_send_attempt_at timestamptz,

  discarded_at    timestamptz,
  discard_reason  text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  unique (organization_id, slip_number),
  unique (organization_id, issue_year, sequence_number),

  constraint payslips_month_valid check (month between 1 and 12),
  constraint payslips_year_valid  check (year between 2000 and 2999),
  -- 送信済みなら送信日時を持つ
  constraint payslips_sent_has_timestamp check (status <> 'sent' or sent_at is not null),
  -- 承認済み以降は必ず承認者を持つ
  constraint payslips_approved_has_approver check (
    status not in ('approved', 'sending', 'sent') or approved_by is not null
  )
);

comment on table public.payslips is
  '給与明細（雇用）／支払明細書（業務委託）。金額は明細の行から計算する。送信済みは変更できず、直すときは破棄して作り直す。';

comment on column public.payslips.recipient_snapshot is
  '渡した時点の宛名（氏名・社員番号・メール）。メンバーの表示名を後で変えても、発行済みの明細は変わらない。';

-- 1 人 1 月 1 枚。破棄したものは数えない
create unique index if not exists payslips_member_month_unique
  on public.payslips (organization_id, member_id, year, month)
  where status <> 'discarded';

create index if not exists payslips_member_idx
  on public.payslips (organization_id, member_id, year, month);

create index if not exists payslips_status_idx
  on public.payslips (organization_id, status);

drop trigger if exists payslips_set_updated_at on public.payslips;
create trigger payslips_set_updated_at
  before update on public.payslips
  for each row execute function app.set_updated_at();


-- -----------------------------------------------------------------------------
-- 3. 明細の行
-- -----------------------------------------------------------------------------

create table if not exists public.payslip_items (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  payslip_id      uuid not null references public.payslips (id) on delete restrict,

  line_no         integer not null,
  -- earning = 支給、deduction = 控除
  section         app.payslip_section not null,
  name            text not null,
  -- 円の整数。控除も正の数で持ち、差し引くのは合計の計算で行う
  amount          bigint not null,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  unique (payslip_id, section, line_no),
  constraint payslip_items_name_present check (btrim(name) <> ''),
  constraint payslip_items_amount_nonnegative check (amount >= 0)
);

comment on table public.payslip_items is
  '明細の行。控除も正の数で持ち、差し引きは合計の計算で行う（マイナスの入力を許すと、支給と控除の区別が崩れる）。';

drop trigger if exists payslip_items_set_updated_at on public.payslip_items;
create trigger payslip_items_set_updated_at
  before update on public.payslip_items
  for each row execute function app.set_updated_at();


-- -----------------------------------------------------------------------------
-- 4. 送信済みは変更できない
-- -----------------------------------------------------------------------------

create or replace function app.guard_payslip_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- 送信済みから動かせるのは「破棄」だけ。
  -- 誤った明細を直す唯一の方法が破棄 → 作り直しなので、ここだけ通す。
  if old.status = 'sent' and new.status <> 'discarded' then
    if new.member_id          is distinct from old.member_id
    or new.kind               is distinct from old.kind
    or new.year               is distinct from old.year
    or new.month              is distinct from old.month
    or new.pay_date           is distinct from old.pay_date
    or new.slip_number        is distinct from old.slip_number
    or new.recipient_snapshot is distinct from old.recipient_snapshot
    or new.gross_total        is distinct from old.gross_total
    or new.deduction_total    is distinct from old.deduction_total
    or new.net_total          is distinct from old.net_total
    or new.pdf_file_id        is distinct from old.pdf_file_id
    or new.status             is distinct from old.status then
      raise exception
        'payslip % has been sent and cannot be modified; discard it and issue a new one instead',
        old.slip_number
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 破棄したものを戻すと、番号を使い回したのと同じことになる
  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'payslip % has been discarded and cannot be reactivated', old.slip_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists payslips_guard_update on public.payslips;
create trigger payslips_guard_update
  before update on public.payslips
  for each row execute function app.guard_payslip_update();

-- 送信済み・送信中・破棄の明細の行は動かせない
create or replace function app.guard_payslip_item_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_status app.payslip_status;
  target_payslip uuid;
begin
  target_payslip := coalesce(new.payslip_id, old.payslip_id);
  select status into current_status from public.payslips where id = target_payslip;

  if current_status in ('sent', 'sending', 'discarded') then
    raise exception 'payslip items cannot be changed once the payslip is %', current_status
      using errcode = 'restrict_violation';
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists payslip_items_guard on public.payslip_items;
create trigger payslip_items_guard
  before insert or update or delete on public.payslip_items
  for each row execute function app.guard_payslip_item_mutation();


-- -----------------------------------------------------------------------------
-- 5. RLS
--
-- 【ここだけ can_view_all を使わない】
--   can_view_all は viewer / admin / owner を通す。
--   しかし給与は個人の収入そのもので、閲覧専用の人に全員分を見せる理由がない。
--   本人は自分の分、admin 以上は全員分、という線にする。
--   roles.ts の「読み取り専用の capability を足さない」という方針からは外れるが、
--   給与だけは意図して別扱いにする（docs/database.md 4-14）。
-- -----------------------------------------------------------------------------

alter table public.payslips      enable row level security;
alter table public.payslip_items enable row level security;
alter table public.payslips      force row level security;
alter table public.payslip_items force row level security;

revoke all on public.payslips, public.payslip_items from anon, authenticated;
-- 【重要】DELETE は誰にも与えない
grant select, insert, update on public.payslips      to authenticated;
grant select, insert, update on public.payslip_items to authenticated;

drop policy if exists payslips_select on public.payslips;
create policy payslips_select on public.payslips
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

drop policy if exists payslips_insert on public.payslips;
create policy payslips_insert on public.payslips
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists payslips_update on public.payslips;
create policy payslips_update on public.payslips
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

drop policy if exists payslip_items_select on public.payslip_items;
create policy payslip_items_select on public.payslip_items
  for select to authenticated
  using (
    exists (
      select 1 from public.payslips p
       where p.id = payslip_items.payslip_id
         and (
           (select app.has_role(p.organization_id, 'admin'))
           or p.member_id = (select app.current_member_id(p.organization_id))
         )
    )
  );

drop policy if exists payslip_items_insert on public.payslip_items;
create policy payslip_items_insert on public.payslip_items
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

drop policy if exists payslip_items_update on public.payslip_items;
create policy payslip_items_update on public.payslip_items
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 6. 保存（admin 以上）
--
-- 【合計は行から計算する】
--   支給の合計 − 控除の合計 = 差引支給額。
--   合計を引数で受け取らないので、行と合わない明細は作れない。
--
-- 【番号は作成時に払い出す】
--   請求書と同じ考え方。破棄しても番号は消費したままにして、欠番を作らない。
--   invoice_counters は doc_type を持つ設計なので、'payslip' で別の連番になる。
-- =============================================================================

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
    -- ── 新しく作る ──────────────────────────────────────────
    created := true;

    select coalesce(value #>> '{}', 'PAY') into prefix
      from public.organization_settings
     where organization_id = org and key = 'payslip_number_prefix';
    prefix := coalesce(nullif(btrim(coalesce(prefix, '')), ''), 'PAY');

    seq := app.next_invoice_sequence(org, target_year, 'payslip');
    number_ := prefix || '-' || target_year::text || '-' || lpad(seq::text, 4, '0');

    insert into public.payslips (
      organization_id, member_id, kind, year, month, pay_date,
      slip_number, sequence_number, issue_year, recipient_snapshot,
      gross_total, deduction_total, net_total, note, recipients,
      status, created_by, updated_by
    ) values (
      org, target_member_id, kind_, target_year, target_month, target_pay_date,
      number_, seq, target_year,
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
  '給与明細／支払明細書を保存する（admin 以上）。合計は行から計算し、引数では受け取らない。保存した時点では送信されない。';


-- =============================================================================
-- 7. 送信の開始と終了
--
--   請求書と同じく、送る前に PDF を確定させ、二重送信を状態で止める。
-- =============================================================================

create or replace function app.begin_payslip_send(
  target_payslip_id uuid,
  target_recipients text[],
  target_pdf_file_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  clean      text[];
  address    text;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status not in ('pending_approval', 'approved') then
    return jsonb_build_object('ok', false, 'reason', 'not_sendable',
                              'current_status', slip.status::text);
  end if;

  if target_pdf_file_id is null then
    return jsonb_build_object('ok', false, 'reason', 'pdf_required');
  end if;

  clean := '{}';
  foreach address in array coalesce(target_recipients, '{}') loop
    address := lower(btrim(address));
    if address = '' then continue; end if;
    if address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      return jsonb_build_object('ok', false, 'reason', 'invalid_recipient', 'address', address);
    end if;
    if not (address = any (clean)) then clean := array_append(clean, address); end if;
  end loop;

  if array_length(clean, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'recipient_required');
  end if;
  if array_length(clean, 1) > 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_recipients');
  end if;

  update public.payslips
     set status        = 'sending',
         recipients    = clean,
         pdf_file_id   = target_pdf_file_id,
         approved_by   = coalesce(slip.approved_by, actor_id),
         approved_at   = coalesce(slip.approved_at, now()),
         send_attempts = slip.send_attempts + 1,
         last_send_attempt_at = now(),
         send_error    = null,
         updated_by    = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id, 'recipients', clean);
end;
$$;

comment on function app.begin_payslip_send is
  '給与明細の送信を始める（admin 以上）。二重送信は status = sending で止める。';

create or replace function app.finish_payslip_send(
  target_payslip_id uuid,
  succeeded boolean,
  failure_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip     public.payslips%rowtype;
  actor_id uuid;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;
  if slip.status <> 'sending' then
    return jsonb_build_object('ok', false, 'reason', 'not_sending',
                              'current_status', slip.status::text);
  end if;

  select member_id into actor_id from app.current_member(slip.organization_id);

  if succeeded then
    update public.payslips
       set status     = 'sent',
           sent_at    = now(),
           sent_by    = actor_id,
           send_error = null,
           updated_by = auth.uid()
     where id = slip.id;
  else
    update public.payslips
       set status     = 'approved',
           send_error = failure_message,
           updated_by = auth.uid()
     where id = slip.id;
  end if;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id, 'sent', succeeded);
end;
$$;

comment on function app.finish_payslip_send is
  '送信の結果を記録する。失敗したら「承認済み・未送信」に戻し、再送できるようにする。';


-- =============================================================================
-- 8. 破棄
--
--   送信済みの明細を直す唯一の方法。番号は消費したまま残す。
-- =============================================================================

create or replace function app.discard_payslip(
  target_payslip_id uuid,
  reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  slip       public.payslips%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into slip from public.payslips where id = target_payslip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payslip_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(slip.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if slip.status in ('sending', 'discarded') then
    return jsonb_build_object('ok', false, 'reason', 'not_discardable',
                              'current_status', slip.status::text);
  end if;

  update public.payslips
     set status         = 'discarded',
         discarded_at   = now(),
         discard_reason = nullif(btrim(coalesce(reason, '')), ''),
         updated_by     = auth.uid()
   where id = slip.id;

  return jsonb_build_object('ok', true, 'payslip_id', slip.id);
end;
$$;


-- -----------------------------------------------------------------------------
-- public の入口
-- -----------------------------------------------------------------------------

create or replace function public.save_payslip(
  target_payslip_id uuid, target_member_id uuid, target_kind text,
  target_year integer, target_month integer, target_pay_date date,
  target_note text, target_items jsonb
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_payslip(target_payslip_id, target_member_id, target_kind,
                          target_year, target_month, target_pay_date, target_note, target_items);
$$;

create or replace function public.begin_payslip_send(
  target_payslip_id uuid, target_recipients text[], target_pdf_file_id uuid
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.begin_payslip_send(target_payslip_id, target_recipients, target_pdf_file_id);
$$;

create or replace function public.finish_payslip_send(
  target_payslip_id uuid, succeeded boolean, failure_message text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.finish_payslip_send(target_payslip_id, succeeded, failure_message);
$$;

create or replace function public.discard_payslip(
  target_payslip_id uuid, reason text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.discard_payslip(target_payslip_id, reason);
$$;

revoke execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  from public, anon;
revoke execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  from public, anon;
grant execute on function app.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  to authenticated;
grant execute on function public.save_payslip(uuid, uuid, text, integer, integer, date, text, jsonb)
  to authenticated;

revoke execute on function app.begin_payslip_send(uuid, text[], uuid) from public, anon;
revoke execute on function public.begin_payslip_send(uuid, text[], uuid) from public, anon;
grant execute on function app.begin_payslip_send(uuid, text[], uuid) to authenticated;
grant execute on function public.begin_payslip_send(uuid, text[], uuid) to authenticated;

revoke execute on function app.finish_payslip_send(uuid, boolean, text) from public, anon;
revoke execute on function public.finish_payslip_send(uuid, boolean, text) from public, anon;
grant execute on function app.finish_payslip_send(uuid, boolean, text) to authenticated;
grant execute on function public.finish_payslip_send(uuid, boolean, text) to authenticated;

revoke execute on function app.discard_payslip(uuid, text) from public, anon;
revoke execute on function public.discard_payslip(uuid, text) from public, anon;
grant execute on function app.discard_payslip(uuid, text) to authenticated;
grant execute on function public.discard_payslip(uuid, text) to authenticated;
