-- =============================================================================
-- 013_settlement_execution.sql
--   精算の実行と取消を、原子的に行う関数
--
-- 【本モジュールの中心価値】
--   approved（承認済み）を settled（返金済み）に変える処理。
--   「承認済みだが未返金の立替」を把握できることが要件 5-1 の中心なので、
--   この遷移が正確であることが最も重要になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- settlement_items の一意制約を見直す
--
-- 【なぜ外すか】
--   当初 UNIQUE(expense_id) で二重精算を防いでいたが、これでは
--   「誤った振込先で精算 → 取消 → 正しく精算し直す」ができない。
--   取消は逆仕訳で表現するため元の settlement_items は残り続け、
--   同じ経費を二度と精算できなくなる。
--
-- 【代わりに何が守るか】
--   app.guard_settlement_item() トリガが
--   「経費のステータスが approved / awaiting_settlement であること」を検査する。
--   精算済みの経費は status = 'settled' なので、二重精算はここで弾かれる。
--   取消すると status は approved に戻るため、精算し直せる。
-- -----------------------------------------------------------------------------

alter table public.settlement_items drop constraint if exists settlement_items_expense_id_key;

create index if not exists settlement_items_expense_idx on public.settlement_items (expense_id);

-- -----------------------------------------------------------------------------
-- 精算の実行
-- -----------------------------------------------------------------------------

create or replace function app.execute_settlement(
  target_member_id uuid,
  expense_ids uuid[],
  settlement_method text default null,
  settlement_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id       uuid;
  actor_role     app.member_role;
  org_id         uuid;
  total          bigint := 0;
  item_count     integer := 0;
  new_settlement_id uuid;
  e              public.expenses%rowtype;
  expense_id     uuid;
begin
  if expense_ids is null or array_length(expense_ids, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_expenses');
  end if;

  -- ── 1. 対象社員と権限を確認する ──────────────────────────
  select m.organization_id into org_id
    from public.organization_members m
   where m.id = target_member_id;

  if org_id is null then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;

  select m.id, m.role into actor_id, actor_role
    from public.organization_members m
   where m.organization_id = org_id
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;

  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 精算の実行は admin 以上に限定する（要件 4-3）
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- ── 2. 対象の経費を行ロック付きで検査する ────────────────
  foreach expense_id in array expense_ids loop
    select * into e
      from public.expenses
     where id = expense_id
       and deleted_at is null
     for update;

    if not found then
      return jsonb_build_object('ok', false, 'reason', 'expense_not_found', 'expense_id', expense_id);
    end if;

    if e.organization_id <> org_id then
      return jsonb_build_object('ok', false, 'reason', 'cross_organization', 'expense_id', expense_id);
    end if;

    if e.payer_member_id is distinct from target_member_id then
      return jsonb_build_object('ok', false, 'reason', 'different_payer', 'expense_id', expense_id);
    end if;

    -- 精算できるのは個人立替のみ（要件 5-3）
    if e.payment_method <> 'personal_advance' then
      return jsonb_build_object('ok', false, 'reason', 'not_settleable', 'expense_id', expense_id);
    end if;

    -- 承認済みでないものは精算できない。
    -- すでに精算済みの経費もここで弾かれる（二重精算の防止）。
    if e.status not in ('approved', 'awaiting_settlement') then
      return jsonb_build_object(
        'ok', false, 'reason', 'not_approved',
        'expense_id', expense_id, 'current_status', e.status
      );
    end if;

    total := total + e.amount;
    item_count := item_count + 1;
  end loop;

  if total <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'zero_amount');
  end if;

  -- ── 3. 精算レコードを作る ────────────────────────────────
  insert into public.settlements
    (organization_id, member_id, amount, settled_by, method, note)
  values
    (org_id, target_member_id, total, actor_id,
     nullif(btrim(coalesce(settlement_method, '')), ''),
     nullif(btrim(coalesce(settlement_note, '')), ''))
  returning id into new_settlement_id;

  -- ── 4. 対象の経費を紐付ける ──────────────────────────────
  --   guard_settlement_item トリガがここで最終確認する。
  --   ステータス更新より先に行う必要がある（トリガが approved を要求するため）。
  insert into public.settlement_items (organization_id, settlement_id, expense_id, amount)
  select org_id, new_settlement_id, ex.id, ex.amount
    from public.expenses ex
   where ex.id = any(expense_ids);

  -- ── 5. 経費を精算済みにする ──────────────────────────────
  update public.expenses
     set status        = 'settled',
         settlement_id = new_settlement_id,
         updated_by    = auth.uid(),
         updated_at    = now()
   where id = any(expense_ids);

  return jsonb_build_object(
    'ok', true,
    'settlement_id', new_settlement_id,
    'amount', total,
    'expense_count', item_count,
    'member_id', target_member_id
  );
end;
$$;

comment on function app.execute_settlement is
  '承認済みの個人立替を社員単位でまとめて精算する。'
  ' 精算レコード・明細・経費のステータスを原子的に更新する（要件 5-5）。';

-- -----------------------------------------------------------------------------
-- 精算の取消
--
-- 【精算レコードは書き換えない】
--   settlements は追記のみ（トリガで UPDATE / DELETE を拒否）。
--   取消は「元を指す負の金額のレコード」を追加して表現する（要件 5-5）。
--   対象の経費は approved に戻り、正しい内容で精算し直せる。
-- -----------------------------------------------------------------------------

create or replace function app.reverse_settlement(
  target_settlement_id uuid,
  reversal_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s          public.settlements%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  restored   integer;
begin
  select * into s
    from public.settlements
   where id = target_settlement_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 逆仕訳そのものは取り消せない
  if s.reversal_of_settlement_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'is_reversal');
  end if;

  -- 二重取消の防止
  if exists (
    select 1 from public.settlements r where r.reversal_of_settlement_id = target_settlement_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_reversed');
  end if;

  select m.id, m.role into actor_id, actor_role
    from public.organization_members m
   where m.organization_id = s.organization_id
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;

  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 逆仕訳レコード（負の金額）
  insert into public.settlements
    (organization_id, member_id, amount, settled_by, note, reversal_of_settlement_id)
  values
    (s.organization_id, s.member_id, -s.amount, actor_id,
     nullif(btrim(coalesce(reversal_note, '')), ''), target_settlement_id);

  -- 対象の経費を未精算に戻す
  update public.expenses
     set status        = 'approved',
         settlement_id = null,
         updated_by    = auth.uid(),
         updated_at    = now()
   where settlement_id = target_settlement_id;

  get diagnostics restored = row_count;

  return jsonb_build_object(
    'ok', true,
    'settlement_id', target_settlement_id,
    'amount', s.amount,
    'restored_expense_count', restored
  );
end;
$$;

comment on function app.reverse_settlement is
  '精算を取り消す。元レコードは書き換えず、負の金額の逆仕訳を追加する。'
  ' 対象の経費は approved に戻り、精算し直せる。';

-- -----------------------------------------------------------------------------
-- public スキーマの公開ラッパー（Supabase の RPC から呼ぶため）
-- -----------------------------------------------------------------------------

create or replace function public.execute_settlement(
  target_member_id uuid,
  expense_ids uuid[],
  settlement_method text default null,
  settlement_note text default null
)
returns jsonb
language sql
volatile
as $$
  select app.execute_settlement(target_member_id, expense_ids, settlement_method, settlement_note);
$$;

create or replace function public.reverse_settlement(
  target_settlement_id uuid,
  reversal_note text default null
)
returns jsonb
language sql
volatile
as $$
  select app.reverse_settlement(target_settlement_id, reversal_note);
$$;

revoke execute on function app.execute_settlement(uuid, uuid[], text, text) from public, anon;
revoke execute on function app.reverse_settlement(uuid, text) from public, anon;
revoke execute on function public.execute_settlement(uuid, uuid[], text, text) from public, anon;
revoke execute on function public.reverse_settlement(uuid, text) from public, anon;

grant execute on function app.execute_settlement(uuid, uuid[], text, text) to authenticated;
grant execute on function app.reverse_settlement(uuid, text) to authenticated;
grant execute on function public.execute_settlement(uuid, uuid[], text, text) to authenticated;
grant execute on function public.reverse_settlement(uuid, text) to authenticated;
