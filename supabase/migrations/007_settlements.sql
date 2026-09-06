-- =============================================================================
-- 007_settlements.sql
--   精算（社員単位の一括精算）
--
-- 【絶対要件】
--   精算レコードは更新・削除を禁止する。取消は逆仕訳レコードで表現する（要件 5-5）。
-- =============================================================================

create table public.settlements (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.organization_members (id),
  amount          bigint not null,
  settled_at      timestamptz not null default now(),
  settled_by      uuid not null references public.organization_members (id),
  method          text,                 -- 'bank_transfer' | 'cash' など。会社ごとに運用
  note            text,
  -- 取消時は、元の精算を指す逆仕訳レコードを作る（元レコードは書き換えない）
  reversal_of_settlement_id uuid references public.settlements (id),
  created_at      timestamptz not null default now(),

  constraint settlements_amount_nonzero check (amount <> 0),
  -- 通常の精算は正の金額、逆仕訳は負の金額
  constraint settlements_reversal_sign check (
    (reversal_of_settlement_id is null and amount > 0)
    or
    (reversal_of_settlement_id is not null and amount < 0)
  )
);

comment on table public.settlements is
  '精算の実行記録。追記のみ。取消は reversal_of_settlement_id を持つ負の金額のレコードで表現する。';

-- 1 つの精算を二重に取り消せない
create unique index settlements_single_reversal
  on public.settlements (reversal_of_settlement_id)
  where reversal_of_settlement_id is not null;

create index settlements_member_idx on public.settlements (organization_id, member_id, settled_at desc);

-- -----------------------------------------------------------------------------
-- settlement_items（精算対象の経費）
-- -----------------------------------------------------------------------------

create table public.settlement_items (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  settlement_id   uuid not null references public.settlements (id) on delete restrict,
  expense_id      uuid not null references public.expenses (id) on delete restrict,
  amount          bigint not null,
  created_at      timestamptz not null default now(),
  -- 同じ経費を二重に精算しない
  unique (expense_id)
);

comment on constraint settlement_items_expense_id_key on public.settlement_items is
  '同じ経費を二重に精算できないようにする。';

create index settlement_items_settlement_idx on public.settlement_items (settlement_id);

-- expenses.settlement_id の FK を張る（006 の時点では settlements が未作成のため）
alter table public.expenses
  add constraint expenses_settlement_fk
  foreign key (settlement_id) references public.settlements (id);

-- -----------------------------------------------------------------------------
-- 追記のみを強制する
-- -----------------------------------------------------------------------------

create trigger settlements_append_only
  before update or delete on public.settlements
  for each row execute function app.reject_mutation();

create trigger settlement_items_append_only
  before update or delete on public.settlement_items
  for each row execute function app.reject_mutation();

-- -----------------------------------------------------------------------------
-- 精算対象の条件を DB 側でも保証する
--   精算できるのは「個人立替 かつ 承認済み（返金待ち）」の経費のみ（要件 5-3）。
--   アプリ側のバグで対象外の経費が混ざっても、ここで止まる。
-- -----------------------------------------------------------------------------

create or replace function app.guard_settlement_item()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e public.expenses%rowtype;
  s public.settlements%rowtype;
begin
  select * into e from public.expenses where id = new.expense_id;
  if not found then
    raise exception 'expense % not found', new.expense_id using errcode = 'foreign_key_violation';
  end if;

  select * into s from public.settlements where id = new.settlement_id;

  if e.organization_id <> new.organization_id or s.organization_id <> new.organization_id then
    raise exception 'settlement_item crosses organizations' using errcode = 'check_violation';
  end if;

  if e.payment_method <> 'personal_advance' then
    raise exception 'expense % is not a personal advance and cannot be settled', e.id
      using errcode = 'check_violation';
  end if;

  if e.status not in ('approved', 'awaiting_settlement') then
    raise exception 'expense % is not approved for settlement (status: %)', e.id, e.status
      using errcode = 'check_violation';
  end if;

  if e.payer_member_id is distinct from s.member_id then
    raise exception 'expense % belongs to a different member than settlement %', e.id, s.id
      using errcode = 'check_violation';
  end if;

  if new.amount <> e.amount then
    raise exception 'settlement_item amount % does not match expense amount %', new.amount, e.amount
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger settlement_items_guard
  before insert on public.settlement_items
  for each row execute function app.guard_settlement_item();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.settlements      enable row level security;
alter table public.settlement_items enable row level security;

alter table public.settlements      force row level security;
alter table public.settlement_items force row level security;

revoke all on public.settlements, public.settlement_items from anon, authenticated;

-- 精算の実行はサーバー側（Server Action）から service_role で行う。
-- 経費のステータス更新と精算レコードの作成を 1 トランザクションにまとめる必要があるため。
grant select on public.settlements      to authenticated;
grant select on public.settlement_items to authenticated;

-- 閲覧: 全件を見られるロール、または自分の精算
create policy settlements_select on public.settlements
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or member_id = (select app.current_member_id(organization_id))
  );

create policy settlement_items_select on public.settlement_items
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or exists (
      select 1 from public.settlements s
       where s.id = settlement_items.settlement_id
         and s.member_id = (select app.current_member_id(settlement_items.organization_id))
    )
  );
