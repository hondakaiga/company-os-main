-- =============================================================================
-- 016_bank_accounts.sql
--   振込先口座を複数登録できるようにし、請求書ごとに選べるようにする。
--
-- 【なぜテーブルに移すのか】
--   これまで振込先は organization_settings の 5 つの key（銀行名・支店・種別・
--   口座番号・名義）に 1 組だけ持っていた。会社が複数の口座を使い分ける場合、
--   請求書を出すたびに会社設定を書き換えることになり、
--   「書き換え忘れたまま別の口座で請求した」という事故が起きる。
--
-- 【請求書に凍結する】
--   どの口座で請求したかは、取引の記録そのものである。
--   口座を後から編集・削除しても、過去の請求書の振込先は変わってはならない。
--   そのため請求先（bill_to_snapshot）と同じく、保存時点の内容を
--   bank_snapshot として請求書に焼き付ける。
--   bank_account_id は「どの口座を選んだか」を辿るためだけに持つ。
--
-- 【削除は論理削除】
--   過去の請求書から参照されるため、行は消さない（要件・コーディング規約）。
--   画面上は一覧から消え、新規の請求書では選べなくなる。
-- =============================================================================

create table public.bank_accounts (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- 画面で見分けるための名前。例「メイン口座」「売上入金用」
  label           text not null,

  bank_name       text not null,
  bank_branch     text not null,
  account_type    text not null,
  account_number  text not null,
  account_holder  text not null,

  -- 請求書を作るときに最初から選ばれている口座。組織に 1 つだけ。
  is_default      boolean not null default false,
  sort_order      integer not null default 0,
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint bank_accounts_account_type_valid
    check (account_type in ('ordinary', 'checking')),
  -- 口座番号は数字のみ。ハイフンや全角が混ざると振込時に弾かれる
  constraint bank_accounts_account_number_format
    check (account_number ~ '^[0-9]{1,10}$')
);

comment on table public.bank_accounts is
  '振込先口座。複数登録でき、請求書ごとに選ぶ。削除は論理削除（過去の請求書から参照されるため）。';

comment on column public.bank_accounts.is_default is
  '請求書の作成画面で最初から選ばれている口座。組織に 1 つだけ（部分一意インデックスで保証）。';

-- 既定の口座は組織に 1 つだけ
create unique index bank_accounts_single_default
  on public.bank_accounts (organization_id)
  where is_default and deleted_at is null;

create index bank_accounts_org_idx
  on public.bank_accounts (organization_id, sort_order)
  where deleted_at is null;

create trigger bank_accounts_set_updated_at
  before update on public.bank_accounts
  for each row execute function app.set_updated_at();

alter table public.bank_accounts enable row level security;
alter table public.bank_accounts force row level security;

revoke all on public.bank_accounts from anon, authenticated;
grant select, insert, update on public.bank_accounts to authenticated;

-- 閲覧は全メンバー（請求書を作るときに選ぶため）
create policy bank_accounts_select on public.bank_accounts
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 登録・変更・論理削除は admin 以上（マスタ管理と同じ扱い）
create policy bank_accounts_insert on public.bank_accounts
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy bank_accounts_update on public.bank_accounts
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- -----------------------------------------------------------------------------
-- これまでの会社設定にあった振込先を 1 件目として引き継ぐ
--   銀行名が入っている組織だけが対象。空の組織には何も作らない。
-- -----------------------------------------------------------------------------

insert into public.bank_accounts
  (organization_id, label, bank_name, bank_branch, account_type,
   account_number, account_holder, is_default, sort_order)
select
  s.organization_id,
  'メイン口座',
  coalesce(nullif(btrim(s.bank_name), ''), '（未設定）'),
  coalesce(nullif(btrim(s.bank_branch), ''), '（未設定）'),
  case when s.account_type in ('ordinary', 'checking') then s.account_type else 'ordinary' end,
  -- 数字以外が混ざっていた場合は取り除く。空になったら 0 を入れて人が直せるようにする
  coalesce(nullif(regexp_replace(coalesce(s.account_number, ''), '[^0-9]', '', 'g'), ''), '0'),
  coalesce(nullif(btrim(s.account_holder), ''), '（未設定）'),
  true,
  0
from (
  select
    organization_id,
    max(value #>> '{}') filter (where key = 'bank_name')           as bank_name,
    max(value #>> '{}') filter (where key = 'bank_branch')         as bank_branch,
    max(value #>> '{}') filter (where key = 'bank_account_type')   as account_type,
    max(value #>> '{}') filter (where key = 'bank_account_number') as account_number,
    max(value #>> '{}') filter (where key = 'bank_account_holder') as account_holder
  from public.organization_settings
  group by organization_id
) s
where nullif(btrim(coalesce(s.bank_name, '')), '') is not null;

-- -----------------------------------------------------------------------------
-- 請求書に振込先を持たせる
-- -----------------------------------------------------------------------------

alter table public.invoices
  add column if not exists bank_account_id uuid references public.bank_accounts (id),
  add column if not exists bank_snapshot jsonb;

comment on column public.invoices.bank_snapshot is
  '保存時点の振込先。口座を後から編集・削除しても、過去の請求書の振込先は変わらない。';

-- 送信済みの請求書は振込先も変更できない
create or replace function app.guard_invoice_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'sent' then
    if new.invoice_number  is distinct from old.invoice_number
    or new.partner_id      is distinct from old.partner_id
    or new.bill_to_snapshot is distinct from old.bill_to_snapshot
    or new.bank_snapshot   is distinct from old.bank_snapshot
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

  if old.status = 'discarded' and new.status <> 'discarded' then
    raise exception 'invoice % has been discarded and cannot be reactivated', old.invoice_number
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 口座の論理削除（既定の口座は、他の口座を既定にしてからでないと消せない）
-- -----------------------------------------------------------------------------

create or replace function app.delete_bank_account(target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  acc        public.bank_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  remaining  integer;
begin
  select * into acc from public.bank_accounts where id = target_id for update;
  if not found or acc.deleted_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(acc.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 最後の 1 つは消させない。振込先が無いと請求書を出せなくなる。
  select count(*) into remaining
    from public.bank_accounts
   where organization_id = acc.organization_id
     and deleted_at is null
     and id <> target_id;

  if remaining = 0 then
    return jsonb_build_object('ok', false, 'reason', 'last_account');
  end if;

  update public.bank_accounts
     set deleted_at = now(),
         is_default = false,
         updated_by = auth.uid()
   where id = target_id;

  -- 既定を消した場合は、残りのうち並び順が先頭のものを既定にする。
  -- 既定が無い状態にすると、請求書の作成画面で何も選ばれていない状態になる。
  if acc.is_default then
    update public.bank_accounts
       set is_default = true
     where id = (
       select id from public.bank_accounts
        where organization_id = acc.organization_id and deleted_at is null
        order by sort_order, created_at
        limit 1
     );
  end if;

  return jsonb_build_object('ok', true, 'was_default', acc.is_default);
end;
$$;

comment on function app.delete_bank_account is
  '振込先口座を論理削除する。最後の 1 つは消せない。既定を消したときは残りの先頭を既定にする。';

create or replace function public.delete_bank_account(target_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_bank_account(target_id);
$$;

revoke execute on function app.delete_bank_account(uuid) from public, anon;
revoke execute on function public.delete_bank_account(uuid) from public, anon;
grant execute on function app.delete_bank_account(uuid) to authenticated;
grant execute on function public.delete_bank_account(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 既定の口座を切り替える（1 つだけという制約を満たしたまま入れ替える）
-- -----------------------------------------------------------------------------

create or replace function app.set_default_bank_account(target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  acc        public.bank_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into acc from public.bank_accounts where id = target_id for update;
  if not found or acc.deleted_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(acc.organization_id);
  if actor_id is null or app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 先に全部を false にしてから 1 つだけ true にする。
  -- 逆順にすると部分一意インデックスに引っかかる。
  update public.bank_accounts
     set is_default = false, updated_by = auth.uid()
   where organization_id = acc.organization_id and is_default and deleted_at is null;

  update public.bank_accounts
     set is_default = true, updated_by = auth.uid()
   where id = target_id;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.set_default_bank_account(target_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_default_bank_account(target_id);
$$;

revoke execute on function app.set_default_bank_account(uuid) from public, anon;
revoke execute on function public.set_default_bank_account(uuid) from public, anon;
grant execute on function app.set_default_bank_account(uuid) to authenticated;
grant execute on function public.set_default_bank_account(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 請求書に焼き付ける振込先の形
--   1 か所で作ることで、新規作成と修正で中身がずれないようにする。
-- -----------------------------------------------------------------------------

create or replace function app.bank_snapshot(acc public.bank_accounts)
returns jsonb
language plpgsql
immutable
as $$
begin
  -- 口座が 1 件も登録されていない組織では、振込先なしの請求書になる。
  -- （PDF には振込先の行が出ない。会社設定が空のときの従来の挙動と同じ）
  if acc.id is null then
    return null;
  end if;

  return jsonb_build_object(
    'label',          acc.label,
    'bank_name',      acc.bank_name,
    'bank_branch',    acc.bank_branch,
    'account_type',   acc.account_type,
    'account_number', acc.account_number,
    'account_holder', acc.account_holder
  );
end;
$$;

revoke execute on function app.bank_snapshot(public.bank_accounts) from public, anon;
grant execute on function app.bank_snapshot(public.bank_accounts) to authenticated;

-- -----------------------------------------------------------------------------
-- app.save_invoice に振込先の指定を足す
--   引数が増えるので、古い版を先に消す（同名 2 つだと呼び出しが曖昧になる）。
-- -----------------------------------------------------------------------------

drop function if exists public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz);
drop function if exists app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz);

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

  -- ── 新規：採番して作る ────────────────────────────────────
  if target_invoice_id is null then
    if target_bank_account_id is null then
      select * into bank from public.bank_accounts
       where organization_id = p.organization_id and deleted_at is null
       order by is_default desc, sort_order, created_at
       limit 1;
    end if;
    bank_id   := bank.id;
    bank_json := app.bank_snapshot(bank);

    seq := app.next_invoice_sequence(p.organization_id, extract(year from target_issue_date)::integer);
    number_text := prefix || '-' || extract(year from target_issue_date)::integer || '-' || lpad(seq::text, 4, '0');

    insert into public.invoices (
      organization_id, invoice_number, sequence_number, issue_year,
      partner_id, bill_to_snapshot, bank_account_id, bank_snapshot,
      recipients, cc, requested_send_mode, requested_send_at,
      issue_date, due_date, subject, note, status, tax_round,
      created_by, updated_by
    ) values (
      p.organization_id, number_text, seq, extract(year from target_issue_date)::integer,
      p.id, snapshot, bank_id, bank_json,
      default_to, default_cc, send_mode, send_at,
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
  '請求書を作成・修正する。金額は明細から DB が計算する。新規作成時に採番し、修正しても番号は変えない。振込先は保存時点の内容を凍結する。';

create or replace function public.save_invoice(
  target_invoice_id uuid, target_partner_id uuid, target_issue_date date, target_due_date date,
  target_subject text, target_note text, target_items jsonb,
  target_send_mode text default 'now', target_send_at timestamptz default null,
  target_bank_account_id uuid default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_invoice(target_invoice_id, target_partner_id, target_issue_date, target_due_date,
                          target_subject, target_note, target_items, target_send_mode, target_send_at,
                          target_bank_account_id);
$$;

revoke execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  from public, anon;
revoke execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  from public, anon;
grant execute on function app.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  to authenticated;
grant execute on function public.save_invoice(uuid, uuid, date, date, text, text, jsonb, text, timestamptz, uuid)
  to authenticated;
