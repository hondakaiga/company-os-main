-- =============================================================================
-- 006_expenses.sql
--   経費（個人立替管理）
--
-- 【本モジュールの中心価値】
--   approved（承認済み）と settled（返金済み）を分離し、
--   「承認済みだが未返金の立替」を把握できるようにする（要件 5-1 / 5-4）。
-- =============================================================================

create table public.expenses (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  -- 立替者。組織メンバーから選択するのが基本。
  payer_member_id uuid references public.organization_members (id),
  -- 「その他」で自由入力された立替者（要件 5-3）。
  -- 【設計判断】この場合は精算対象にできない（振込先を特定できないため）。
  --   支払方法は personal_advance 以外を選ばせる運用とし、制約で保証する。
  payer_name_other text,

  used_on         date,                                   -- 空欄なら申請日を使う
  category_id     uuid not null references public.expense_categories (id),
  amount          bigint not null,                        -- 税込・円
  tax_rate_type   app.tax_rate_type not null,
  payment_method  app.payment_method not null,
  description     text not null,
  partner_id      uuid references public.partners (id),
  partner_name_raw text,                                  -- マスタ未登録の店舗名
  has_receipt     boolean not null,
  note            text,

  status          app.expense_status not null default 'draft',
  submitted_at    timestamptz,
  approved_by     uuid references public.organization_members (id),
  approved_at     timestamptz,
  settlement_id   uuid,                                   -- FK は 007 で追加する
  deleted_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint expenses_amount_positive check (amount > 0),

  -- 立替者はメンバーか自由入力のどちらか一方
  constraint expenses_payer_present check (
    (payer_member_id is not null and payer_name_other is null)
    or
    (payer_member_id is null and payer_name_other is not null)
  ),

  -- 自由入力の立替者は精算対象にできない（振込先を特定できないため）
  constraint expenses_other_payer_not_settleable check (
    payer_name_other is null or payment_method <> 'personal_advance'
  ),

  -- 精算済みなら精算レコードを持ち、そうでなければ持たない
  constraint expenses_settlement_consistent check (
    (status = 'settled' and settlement_id is not null)
    or
    (status <> 'settled' and settlement_id is null)
  )
);

comment on table public.expenses is
  '経費。payment_method = personal_advance のみが精算対象。法人カード・現金は記帳のみ（要件 5-3）。';

comment on column public.expenses.tax_rate_type is
  '「unknown（不明）」を許可する。判断に迷う入力者を止めないため。月次集計で要確認として警告する。';

create index expenses_org_status_idx  on public.expenses (organization_id, status) where deleted_at is null;
create index expenses_payer_idx       on public.expenses (organization_id, payer_member_id, status) where deleted_at is null;
create index expenses_used_on_idx     on public.expenses (organization_id, used_on) where deleted_at is null;
create index expenses_amount_idx      on public.expenses (organization_id, amount) where deleted_at is null;
create index expenses_settlement_idx  on public.expenses (settlement_id) where settlement_id is not null;

create trigger expenses_set_updated_at
  before update on public.expenses
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- receipts（領収書ファイル）
-- -----------------------------------------------------------------------------

create table public.receipts (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  expense_id      uuid not null references public.expenses (id) on delete restrict,
  file_id         uuid not null references public.files (id) on delete restrict,
  -- 表示用の縮小画像。原本は file_id 側にそのまま保存する（再圧縮しない）。
  thumbnail_file_id uuid references public.files (id),
  sort_order      integer not null default 0,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  unique (expense_id, file_id)
);

comment on table public.receipts is
  '領収書。画像の解像度・カラー情報は files 側に保存する（電子帳簿保存法スキャナ保存対応）。';

create index receipts_expense_idx on public.receipts (expense_id);

-- -----------------------------------------------------------------------------
-- ai_reviews（AI 読取結果）
-- -----------------------------------------------------------------------------

create table public.ai_reviews (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  target_type     text not null,          -- 'expense' | 'received_invoice'
  target_id       uuid not null,
  provider        text not null,          -- 'openai' | 'anthropic'
  model           text not null,
  raw_response    jsonb,
  extracted       jsonb not null,         -- AI が抽出した値
  accepted        jsonb,                  -- 人間が最終確定した値
  confidence      numeric(4, 3),
  created_at      timestamptz not null default now(),
  constraint ai_reviews_confidence_range check (confidence is null or (confidence >= 0 and confidence <= 1))
);

comment on table public.ai_reviews is
  'AI 抽出結果と人間の最終値の両方を保存する。誤読率を後から測定するため（設計提案書 8-1 リスク 7）。';

create index ai_reviews_target_idx on public.ai_reviews (organization_id, target_type, target_id);

-- -----------------------------------------------------------------------------
-- ステータス遷移の保護
--   精算済みの経費は内容を変更できない。
-- -----------------------------------------------------------------------------

create or replace function app.guard_expense_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'settled' and new.status = 'settled' then
    if new.amount           is distinct from old.amount
    or new.category_id      is distinct from old.category_id
    or new.payment_method   is distinct from old.payment_method
    or new.payer_member_id  is distinct from old.payer_member_id
    or new.used_on          is distinct from old.used_on
    or new.settlement_id    is distinct from old.settlement_id then
      raise exception 'settled expense % cannot be modified', old.id
        using errcode = 'restrict_violation';
    end if;
  end if;

  -- 物理削除は権限で禁止しているが、論理削除も精算済みには許さない
  if old.status = 'settled' and new.deleted_at is not null and old.deleted_at is null then
    raise exception 'settled expense % cannot be deleted', old.id
      using errcode = 'restrict_violation';
  end if;

  return new;
end;
$$;

create trigger expenses_guard_update
  before update on public.expenses
  for each row execute function app.guard_expense_update();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.expenses   enable row level security;
alter table public.receipts   enable row level security;
alter table public.ai_reviews enable row level security;

alter table public.expenses   force row level security;
alter table public.receipts   force row level security;
alter table public.ai_reviews force row level security;

revoke all on public.expenses, public.receipts, public.ai_reviews from anon, authenticated;

-- 【重要】DELETE は誰にも与えない（要件 3-4 / 11-2）
grant select, insert, update on public.expenses   to authenticated;
grant select, insert         on public.receipts   to authenticated;
grant select                 on public.ai_reviews to authenticated;

-- 閲覧範囲（要件 4-3）
--   viewer / admin / owner : 組織の全件
--   member                 : 自分が立て替えた分と自分が作成した分のみ
create policy expenses_select on public.expenses
  for select to authenticated
  using (
    (select app.can_view_all(organization_id))
    or payer_member_id = (select app.current_member_id(organization_id))
    or created_by = (select auth.uid())
  );

create policy expenses_insert on public.expenses
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'member')));

-- 更新: admin 以上（承認・差戻し）、または本人の draft / returned（修正して再申請）
create policy expenses_update on public.expenses
  for update to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or (
      status in ('draft', 'returned')
      and payer_member_id = (select app.current_member_id(organization_id))
    )
  )
  with check ((select app.is_member(organization_id)));

create policy receipts_select on public.receipts
  for select to authenticated using ((select app.is_member(organization_id)));
create policy receipts_insert on public.receipts
  for insert to authenticated with check ((select app.has_role(organization_id, 'member')));

create policy ai_reviews_select on public.ai_reviews
  for select to authenticated using ((select app.is_member(organization_id)));
