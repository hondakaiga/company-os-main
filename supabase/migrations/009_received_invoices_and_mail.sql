-- =============================================================================
-- 009_received_invoices_and_mail.sql
--   受領請求書（Resend Inbound 経由）とメール送信記録
-- =============================================================================

-- -----------------------------------------------------------------------------
-- received_invoices
-- -----------------------------------------------------------------------------

create table public.received_invoices (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  partner_id      uuid references public.partners (id),
  -- AI が読み取った生の値。人が確認して partner_id に紐付ける。
  issuer_name_raw text,
  invoice_number_raw text,

  amount          bigint,
  issue_date      date,
  due_date        date,

  file_id         uuid references public.files (id),
  status          app.received_invoice_status not null default 'unconfirmed',
  paid_on         date,
  payment_method  text,

  received_at     timestamptz not null default now(),
  source          text not null default 'inbound_email',
  -- 添付が無い・PDF でないメールも取りこぼさないよう、原メールを保持する
  raw_email       jsonb,
  confirmed_by    uuid references public.organization_members (id),
  confirmed_at    timestamptz,
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.users (id),

  -- AI 抽出の結果を自動で支払済にしない（要件 6-8）
  constraint received_invoices_paid_requires_confirmation check (
    status <> 'paid' or (confirmed_at is not null and paid_on is not null)
  )
);

comment on table public.received_invoices is
  '受領請求書。Resend Inbound で受信し AI が読み取るが、確認は必ず人が行う（要件 6-8）。';

create index received_invoices_status_idx    on public.received_invoices (organization_id, status);
create index received_invoices_due_date_idx  on public.received_invoices (organization_id, due_date)
  where status <> 'paid';
create index received_invoices_issue_date_idx on public.received_invoices (organization_id, issue_date);
create index received_invoices_amount_idx    on public.received_invoices (organization_id, amount);

create trigger received_invoices_set_updated_at
  before update on public.received_invoices
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- email_messages / email_events
-- -----------------------------------------------------------------------------

create table public.email_messages (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  provider        text not null default 'resend',
  provider_message_id text,
  to_addresses    text[] not null,
  cc_addresses    text[] not null default '{}',
  bcc_addresses   text[] not null default '{}',
  subject         text not null,
  body            text,
  -- 'invoice' | 'monthly_report' など
  related_type    text,
  related_id      uuid,
  status          app.email_status not null default 'queued',
  error           text,
  attempt         integer not null default 1,
  sent_at         timestamptz,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.users (id)
);

comment on table public.email_messages is
  '送信記録。成否・日時・宛先・エラーを必ず記録し、失敗時は再送できるようにする（要件 7-4）。';

create index email_messages_related_idx on public.email_messages (organization_id, related_type, related_id);
create index email_messages_status_idx  on public.email_messages (organization_id, status, created_at desc);

create table public.email_events (
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  id               bigint generated always as identity primary key,
  email_message_id uuid not null references public.email_messages (id) on delete restrict,
  -- 'delivered' | 'bounced' | 'complained' | 'opened' など Resend の Webhook イベント
  event            text not null,
  payload          jsonb,
  occurred_at      timestamptz not null default now()
);

comment on table public.email_events is
  'Resend Webhook から受け取る配信イベント。到達性の監視に使う（設計提案書 8-1 リスク 6）。';

create index email_events_message_idx on public.email_events (email_message_id, occurred_at desc);
create index email_events_bounce_idx  on public.email_events (organization_id, occurred_at desc)
  where event in ('bounced', 'complained');

-- 送信記録は書き換えない（誤送信の証跡を残すため）
create trigger email_events_append_only
  before update or delete on public.email_events
  for each row execute function app.reject_mutation();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.received_invoices enable row level security;
alter table public.email_messages    enable row level security;
alter table public.email_events      enable row level security;

alter table public.received_invoices force row level security;
alter table public.email_messages    force row level security;
alter table public.email_events      force row level security;

revoke all on public.received_invoices, public.email_messages, public.email_events
  from anon, authenticated;

-- 受領請求書: 閲覧は全メンバー、確認・支払記録は admin 以上。
-- 登録は Inbound Webhook（service_role）が行うため authenticated には INSERT を与えない。
grant select, update on public.received_invoices to authenticated;

create policy received_invoices_select on public.received_invoices
  for select to authenticated using ((select app.is_member(organization_id)));

create policy received_invoices_update on public.received_invoices
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- メール送信記録: 閲覧は admin 以上。送信そのものは service_role が記録する。
grant select on public.email_messages to authenticated;
grant select on public.email_events   to authenticated;

create policy email_messages_select on public.email_messages
  for select to authenticated using ((select app.has_role(organization_id, 'admin')));

create policy email_events_select on public.email_events
  for select to authenticated using ((select app.has_role(organization_id, 'admin')));
