-- =============================================================================
-- 024. 交通費を「出勤日ごとに 1 行」で入れられるようにする
--
-- 【なぜ経費の中に入れるか】
--   交通費は立替えて後で返してもらうお金で、承認も精算も既存の経費と同じ流れになる。
--   別の表にすると、精算（app.execute_settlement）・未精算額のビュー・月次集計を
--   すべて二重に書くことになり、合計が合わない画面が必ず出る。
--   経費の行に「交通費として入れた」印と、交通費だけに要る欄を足す。
--
-- 【なぜ列を足すだけで済むか】
--   承認から精算までの流れは status と payment_method だけを見ている。
--   行の形が変わっても、その流れには一切触らずに済む。
--
-- 【領収書なしを「要確認」にしない】
--   電車賃は領収書が出ないのが普通で、3 万円未満の公共交通機関は
--   帳簿の記載だけで仕入税額控除が認められる（公共交通機関特例）。
--   交通費の行まで「領収書なし」で要確認にすると、
--   毎日の行がすべて要確認になり、本当に確認が要る経費が埋もれる。
--   そのかわり、金額が大きいときは入力画面で注意を出す（domain/transport.ts）。
--
-- 【金額は手入力】
--   実費をその都度入れる運用である（先方確認 2026-10-07）。
--   現場ごとの定額を持つ案もあったが、まず実費から始める。
--   往復かどうかは金額には効かせず、根拠として残すだけにする。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 経費の行に交通費の欄を足す
-- -----------------------------------------------------------------------------

alter table public.expenses
  add column if not exists is_transport          boolean not null default false,
  -- 現場マスタ（実績管理が有効な会社だけ）。無効な会社では null のまま使う
  add column if not exists transport_site_id     uuid references public.performance_sites (id),
  -- 行き先。現場マスタを選んだときも名前を焼き付ける（マスタ名を直しても過去は変わらない）
  add column if not exists transport_destination text,
  -- 区間。「新宿〜町田」のように、金額の根拠になる
  add column if not exists transport_route       text,
  add column if not exists transport_round_trip  boolean;

comment on column public.expenses.is_transport is
  '交通費の形で入力された行。領収書が無くても要確認にしない（公共交通機関特例）。';
comment on column public.expenses.transport_destination is
  '行き先。現場マスタを選んだ場合もその時点の名前を焼き付ける。マスタの改名で過去の根拠が変わらないようにするため。';
comment on column public.expenses.transport_route is
  '区間（例: 新宿〜町田）。金額の根拠として残す。';
comment on column public.expenses.transport_round_trip is
  '往復なら true。金額には効かせない（金額は実費の手入力）。';

-- 交通費でない行に交通費の欄が入らないようにする
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'expenses_transport_fields_only_for_transport'
       and conrelid = 'public.expenses'::regclass
  ) then
    alter table public.expenses
      add constraint expenses_transport_fields_only_for_transport check (
        is_transport
        or (transport_site_id is null
            and transport_destination is null
            and transport_route is null
            and transport_round_trip is null)
      );
  end if;
end;
$$;

-- 「この人のこの月の交通費」を引く。入れ忘れの検出にも使う
create index if not exists expenses_transport_idx
  on public.expenses (organization_id, payer_member_id, used_on)
  where is_transport and deleted_at is null;


-- -----------------------------------------------------------------------------
-- 2. 精算済みの行は交通費の欄も変えられない
--
--   金額の根拠そのものなので、精算が終わったあとに書き換えられては困る。
-- -----------------------------------------------------------------------------

create or replace function app.guard_expense_update()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'settled' and new.status = 'settled' then
    if new.amount                is distinct from old.amount
    or new.category_id           is distinct from old.category_id
    or new.payment_method        is distinct from old.payment_method
    or new.payer_member_id       is distinct from old.payer_member_id
    or new.used_on               is distinct from old.used_on
    or new.settlement_id         is distinct from old.settlement_id
    or new.is_transport          is distinct from old.is_transport
    or new.transport_site_id     is distinct from old.transport_site_id
    or new.transport_destination is distinct from old.transport_destination
    or new.transport_route       is distinct from old.transport_route
    or new.transport_round_trip  is distinct from old.transport_round_trip then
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


-- -----------------------------------------------------------------------------
-- 3. 交通費の行は「領収書なし」で要確認にしない
--
--   列を足すので create or replace では置き換えられない。落として作り直す。
-- -----------------------------------------------------------------------------

drop view if exists public.v_expense_settlement_status;

create view public.v_expense_settlement_status
with (security_invoker = true)
as
  select
    e.organization_id,
    e.id                as expense_id,
    e.payer_member_id,
    e.amount,
    e.status,
    e.payment_method,
    e.used_on,
    e.category_id,
    e.settlement_id,
    e.is_transport,
    -- 精算対象かどうか（個人立替のみ）
    (e.payment_method = 'personal_advance')                          as is_settleable,
    -- 承認待ち
    (e.status = 'submitted')                                          as is_awaiting_approval,
    -- 承認済みだが未返金。本モジュールの中心指標（要件 5-1）。
    (e.payment_method = 'personal_advance'
      and e.status in ('approved', 'awaiting_settlement'))            as is_unsettled,
    -- 要確認フラグ（要件 5-7）
    (e.tax_rate_type = 'unknown')                                     as needs_review_tax_rate,
    -- 交通費は領収書が出ないのが普通なので、ここでは要確認にしない（024）
    (not e.has_receipt and not e.is_transport)                        as needs_review_receipt,
    ec.is_unknown                                                     as needs_review_category
  from public.expenses e
  join public.expense_categories ec on ec.id = e.category_id
  where e.deleted_at is null;

comment on view public.v_expense_settlement_status is
  '経費 1 件ごとの精算状況と要確認フラグ。交通費は領収書が無くても要確認にしない（公共交通機関特例）。';

grant select on public.v_expense_settlement_status to authenticated;


-- =============================================================================
-- 4. 1 か月ぶんの交通費をまとめて保存する
--
-- 【なぜまとめて送るか】
--   出勤日ごとに 1 行なので、1 か月で 20 行前後になる。
--   1 行ずつ保存すると、画面を 1 回押すのに 20 往復する。
--
-- 【日付ごとに 1 行】
--   同じ人の同じ日の交通費は 1 行にそろえる。
--   2 現場を回った日は、区間に両方を書いて実費の合計を入れる運用にする。
--   行を増やせるようにすると、重複して入れた行に誰も気づけない。
--
-- 【触れるのは下書きと差戻しだけ】
--   申請済み・承認済み・精算済みの行は、この画面からは変えない。
--   承認した金額が後から黙って変わると、承認そのものが意味を失う。
--   変えたい場合は、経費の画面で差し戻してもらう。
--
-- 【金額を空にすると取り消す】
--   打ち間違えた日を消す手段が要る。下書きの行だけ論理削除する。
-- =============================================================================

create or replace function app.save_transport_expenses(
  target_member_id uuid,
  target_rows      jsonb,
  target_submit    boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m            public.organization_members%rowtype;
  org          uuid;
  actor_id     uuid;
  actor_role   app.member_role;
  is_admin     boolean;
  category     public.expense_categories%rowtype;
  category_code text;
  row_         jsonb;
  used_on_     date;
  amount_      bigint;
  site_id_     uuid;
  site         public.performance_sites%rowtype;
  destination_ text;
  route_       text;
  round_trip_  boolean;
  existing     public.expenses%rowtype;
  new_status   app.expense_status;
  saved        integer := 0;
  cleared      integer := 0;
  skipped      integer := 0;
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
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');

  -- 他人の立替を入れられるのは管理者だけ
  if actor_id <> target_member_id and not is_admin then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- 交通費に使う勘定科目は会社設定で決める（会社ごとに科目の作りが違うため）
  select coalesce(value #>> '{}', 'travel') into category_code
    from public.organization_settings
   where organization_id = org and key = 'transport_category_code';
  category_code := coalesce(category_code, 'travel');

  select * into category from public.expense_categories
   where organization_id = org and code = category_code and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'transport_category_missing',
                              'code', category_code);
  end if;

  new_status := case when target_submit then 'submitted' else 'draft' end;

  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    used_on_ := (row_ ->> 'used_on')::date;
    if used_on_ is null then
      return jsonb_build_object('ok', false, 'reason', 'date_required');
    end if;

    amount_      := coalesce((row_ ->> 'amount')::bigint, 0);
    site_id_     := nullif(row_ ->> 'site_id', '')::uuid;
    route_       := nullif(btrim(coalesce(row_ ->> 'route', '')), '');
    destination_ := nullif(btrim(coalesce(row_ ->> 'destination', '')), '');
    round_trip_  := coalesce((row_ ->> 'round_trip')::boolean, false);

    -- 現場を選んだときは、その時点の名前を焼き付ける。
    -- マスタを改名しても、過去の交通費の根拠は変わらないようにするため。
    if site_id_ is not null then
      select * into site from public.performance_sites
       where id = site_id_ and organization_id = org and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'site_not_found');
      end if;
      destination_ := coalesce(destination_, site.name);
    end if;

    select * into existing from public.expenses
     where organization_id = org
       and payer_member_id = target_member_id
       and used_on = used_on_
       and is_transport
       and deleted_at is null
     order by created_at
     limit 1
     for update;

    if found then
      -- 申請より先に進んだ行には触れない
      if existing.status not in ('draft', 'returned') then
        skipped := skipped + 1;
        continue;
      end if;

      if amount_ <= 0 then
        update public.expenses
           set deleted_at = now(), updated_by = auth.uid()
         where id = existing.id;
        cleared := cleared + 1;
        continue;
      end if;

      update public.expenses
         set amount                = amount_,
             category_id           = category.id,
             transport_site_id     = site_id_,
             transport_destination = destination_,
             transport_route       = route_,
             transport_round_trip  = round_trip_,
             description           = coalesce(destination_, route_, '交通費'),
             status                = new_status,
             submitted_at          = case when target_submit then now() else existing.submitted_at end,
             updated_by            = auth.uid()
       where id = existing.id;
      saved := saved + 1;
      continue;
    end if;

    -- 金額が無い日は、そもそも作らない
    if amount_ <= 0 then
      continue;
    end if;

    insert into public.expenses (
      organization_id, payer_member_id, used_on, category_id, amount,
      tax_rate_type, payment_method, description,
      has_receipt, is_transport,
      transport_site_id, transport_destination, transport_route, transport_round_trip,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_,
      new_status, case when target_submit then now() else null end,
      auth.uid(), auth.uid()
    );
    saved := saved + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'saved', saved,
    'cleared', cleared,
    'skipped', skipped,
    'submitted', target_submit
  );
end;
$$;

comment on function app.save_transport_expenses is
  '1 か月ぶんの交通費をまとめて保存する。自分の分は member 以上、他人の分は admin 以上。日付ごとに 1 行。下書きと差戻しの行だけを書き換え、金額を空にすると取り消す。';

create or replace function public.save_transport_expenses(
  target_member_id uuid, target_rows jsonb, target_submit boolean default false
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_transport_expenses(target_member_id, target_rows, target_submit);
$$;

revoke execute on function app.save_transport_expenses(uuid, jsonb, boolean) from public, anon;
revoke execute on function public.save_transport_expenses(uuid, jsonb, boolean) from public, anon;
grant execute on function app.save_transport_expenses(uuid, jsonb, boolean) to authenticated;
grant execute on function public.save_transport_expenses(uuid, jsonb, boolean) to authenticated;
