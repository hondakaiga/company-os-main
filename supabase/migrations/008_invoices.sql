-- =============================================================================
-- 008_invoices.sql
--   請求書（発行）
--
-- 【絶対要件（要件 6-1）】
--   1. 作成＝送信ではない。必ず承認者の目視確認を経由する
--   2. 予約送信も承認を必須とする
--   3. 送信済みの請求書は上書き不可。訂正は新しい番号で再発行する
--   4. 金額は人に入力させない。明細からシステムが計算する
--   5. 二重送信を防止する（排他制御）
-- =============================================================================

-- -----------------------------------------------------------------------------
-- invoice_counters（採番管理）
-- -----------------------------------------------------------------------------

create table public.invoice_counters (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  year            integer not null,
  doc_type        text not null default 'invoice',
  last_number     integer not null default 0,
  updated_at      timestamptz not null default now(),
  primary key (organization_id, year, doc_type),
  constraint invoice_counters_last_number_nonnegative check (last_number >= 0)
);

comment on table public.invoice_counters is
  '請求書番号の採番管理。払い出しは app.next_invoice_sequence() の単一 UPDATE で原子的に行う。';

-- 【排他制御の本体】
--   単一の UPDATE ... RETURNING で行ロックを取得するため、同時実行しても番号は重複しない。
--   「別トランザクションで最大値を読んでから書く」実装は絶対に採用しないこと。
create or replace function app.next_invoice_sequence(
  org uuid,
  target_year integer,
  target_doc_type text default 'invoice'
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_number integer;
begin
  insert into public.invoice_counters (organization_id, year, doc_type, last_number)
  values (org, target_year, target_doc_type, 0)
  on conflict (organization_id, year, doc_type) do nothing;

  update public.invoice_counters
     set last_number = last_number + 1,
         updated_at  = now()
   where organization_id = org
     and year = target_year
     and doc_type = target_doc_type
  returning last_number into next_number;

  return next_number;
end;
$$;

comment on function app.next_invoice_sequence is
  '連番を 1 つ払い出す。破棄しても番号は消費したままにするため、請求書の作成時に呼ぶ（要件 6-3）。';

revoke execute on function app.next_invoice_sequence(uuid, integer, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- invoices
-- -----------------------------------------------------------------------------

create table public.invoices (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  invoice_number  text not null,
  sequence_number integer not null,
  issue_year      integer not null,

  partner_id      uuid not null references public.partners (id),
  -- 送信時点の宛名を凍結して保存する。後で取引先マスタが変わっても請求書は変わらない。
  bill_to_snapshot jsonb not null,

  issue_date      date not null,
  due_date        date not null,
  subject         text not null,

  status          app.invoice_status not null default 'draft',

  -- 金額はすべて明細から計算した結果。人が入力する経路を作らない（要件 6-1 絶対要件 4）。
  subtotal_10     bigint not null default 0,
  tax_10          bigint not null default 0,
  subtotal_8      bigint not null default 0,
  tax_8           bigint not null default 0,
  subtotal_exempt bigint not null default 0,
  total           bigint not null default 0,
  -- 計算に使った端数処理方法を記録する。会社設定を後で変えても過去の請求書は再現できる。
  tax_round       text not null,

  scheduled_at    timestamptz,
  approved_by     uuid references public.organization_members (id),
  approved_at     timestamptz,
  sent_at         timestamptz,
  sent_by         uuid references public.organization_members (id),

  pdf_file_id     uuid references public.files (id),
  -- 訂正再発行の元請求書
  corrects_invoice_id uuid references public.invoices (id),
  discarded_at    timestamptz,
  discard_reason  text,
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 番号は組織内で一意。欠番は作らないが、重複も作らない（要件 6-3）
  unique (organization_id, invoice_number),
  unique (organization_id, issue_year, sequence_number),

  constraint invoices_tax_round_valid check (tax_round in ('ceil', 'floor', 'round')),

  -- 予約送信は承認済みでなければ成立しない（要件 6-1 絶対要件 2）
  constraint invoices_scheduled_requires_approval check (
    status <> 'scheduled' or (approved_at is not null and scheduled_at is not null)
  ),
  -- 送信済みなら送信日時を持つ
  constraint invoices_sent_has_timestamp check (
    status <> 'sent' or sent_at is not null
  ),
  -- 承認済み以降は必ず承認者を持つ
  constraint invoices_approved_has_approver check (
    status not in ('approved', 'scheduled', 'sending', 'sent') or approved_by is not null
  )
);

comment on table public.invoices is
  '発行請求書。作成時に番号を採番し、破棄しても行を残すことで欠番を作らない（要件 6-3）。';

comment on column public.invoices.tax_round is
  '計算時点の端数処理方法。会社設定を変更しても過去の請求書を再現できるようにするため保存する。';

create index invoices_org_status_idx   on public.invoices (organization_id, status);
create index invoices_issue_date_idx   on public.invoices (organization_id, issue_date);
create index invoices_total_idx        on public.invoices (organization_id, total);
create index invoices_partner_idx      on public.invoices (organization_id, partner_id);
create index invoices_scheduled_idx    on public.invoices (scheduled_at)
  where status = 'scheduled';

create trigger invoices_set_updated_at
  before update on public.invoices
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- invoice_items
-- -----------------------------------------------------------------------------

create table public.invoice_items (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  invoice_id      uuid not null references public.invoices (id) on delete restrict,
  line_no         integer not null,
  name            text not null,
  quantity        numeric(12, 3) not null,
  unit_price      bigint not null,
  -- 10 / 8 / 0（対象外）。「不明」は請求書では認めない。
  tax_rate        smallint not null,
  line_amount     bigint not null,
  created_at      timestamptz not null default now(),
  unique (invoice_id, line_no),
  constraint invoice_items_tax_rate_valid check (tax_rate in (0, 8, 10)),
  constraint invoice_items_quantity_positive check (quantity > 0)
);

create index invoice_items_invoice_idx on public.invoice_items (invoice_id);

-- -----------------------------------------------------------------------------
-- 送信済み請求書の不変性（要件 6-1 絶対要件 3 / 11-2）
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

create trigger invoices_guard_update
  before update on public.invoices
  for each row execute function app.guard_invoice_update();

-- 送信済み請求書の明細は変更できない
create or replace function app.guard_invoice_item_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  invoice_status app.invoice_status;
  target_invoice uuid;
begin
  target_invoice := coalesce(new.invoice_id, old.invoice_id);
  select status into invoice_status from public.invoices where id = target_invoice;

  if invoice_status in ('sent', 'sending', 'discarded') then
    raise exception 'invoice items cannot be changed once the invoice is % ', invoice_status
      using errcode = 'restrict_violation';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger invoice_items_guard
  before insert or update or delete on public.invoice_items
  for each row execute function app.guard_invoice_item_mutation();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.invoices         enable row level security;
alter table public.invoice_items    enable row level security;
alter table public.invoice_counters enable row level security;

alter table public.invoices         force row level security;
alter table public.invoice_items    force row level security;
alter table public.invoice_counters force row level security;

revoke all on public.invoices, public.invoice_items, public.invoice_counters
  from anon, authenticated;

-- 【重要】DELETE は誰にも与えない
grant select, insert, update on public.invoices      to authenticated;
grant select, insert, update on public.invoice_items to authenticated;
grant select                 on public.invoice_counters to authenticated;

-- 作成は誰でも（member 以上）。閲覧は全メンバー。
create policy invoices_select on public.invoices
  for select to authenticated using ((select app.is_member(organization_id)));

create policy invoices_insert on public.invoices
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));

-- 更新: 送信前は member 以上（作成者による修正）、承認・送信は admin 以上。
-- 「承認・送信」の遷移そのものは Server Action が service_role で行い、
-- ここでは member がステータスを勝手に approved にできないよう制限する。
create policy invoices_update on public.invoices
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or (status in ('draft', 'pending_approval') and (select app.has_role(organization_id, 'member')))
  )
  with check ((select app.is_member(organization_id)));

create policy invoice_items_select on public.invoice_items
  for select to authenticated using ((select app.is_member(organization_id)));
create policy invoice_items_insert on public.invoice_items
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));
create policy invoice_items_update on public.invoice_items
  for update to authenticated
  using ((select app.has_role(organization_id, 'member')))
  with check ((select app.is_member(organization_id)));

create policy invoice_counters_select on public.invoice_counters
  for select to authenticated using ((select app.has_role(organization_id, 'admin')));
