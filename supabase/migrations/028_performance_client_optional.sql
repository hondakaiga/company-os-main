-- =============================================================================
-- 028. 実績の「クライアント」を会社設定で使う／使わないを選べるようにする
--
-- 【なぜ】
--   実績の標準は「どの現場で・だれが・何件」を見えるようにすること。
--   クライアント（その仕事の発注元・委託元）を記録する業務がない会社もある（利用者に確認、2026-10-11）。
--   これまでは必須だったため、取引先を登録しないと実績が 1 件も登録できなかった。
--
-- 【変えること】
--   1. performance_entries.client_id を空にできるようにする
--   2. app.save_performance_day を差し替える
--      - 会社設定 performance_client_enabled が true の会社: これまでどおり必須（無ければ client_required）
--      - false（既定）の会社: 受け取っても保存しない（null で入れる）
--
-- 【既存のデータ】
--   消さない・書き換えない。後から無効にした会社でも、それまでのクライアントは残る。
--
-- 何度流しても同じ結果になる（SQL Editor はトランザクションにならないため）。
-- =============================================================================

alter table public.performance_entries alter column client_id drop not null;

comment on column public.performance_entries.client_id is
  'その仕事の発注元（取引先）。会社設定 performance_client_enabled が true の会社だけ必須。false の会社では null（028）。';

create or replace function app.save_performance_day(
  target_day_id    uuid,
  target_member_id uuid,
  target_work_date date,
  target_worked    boolean,
  target_note      text,
  target_entries   jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m          public.organization_members%rowtype;
  day        public.performance_days%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
  is_self    boolean;
  days_ago   integer;
  entry      jsonb;
  idx        integer := 0;
  v_carrier  public.performance_carriers%rowtype;
  v_site     public.performance_sites%rowtype;
  v_client   public.partners%rowtype;
  n_mnp integer; n_new integer; n_up integer;
  n_card integer; n_denki integer; n_hikari integer;
  created    boolean;
  use_client boolean;
  v_client_id uuid;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  -- 会社設定: 実績にクライアント（発注元）を記録するか（既定は記録しない）
  use_client := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                           where organization_id = org and key = 'performance_client_enabled'), false);

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if app.role_rank(actor_role) < app.role_rank('member') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  is_admin := app.role_rank(actor_role) >= app.role_rank('admin');
  is_self  := (actor_id = target_member_id);

  -- 他人の実績を登録・修正できるのは管理者のみ
  if not is_admin and not is_self then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- ── 日付 ────────────────────────────────────────────────
  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  days_ago := app.today_jst() - target_work_date;

  if target_worked is null then
    return jsonb_build_object('ok', false, 'reason', 'worked_required');
  end if;

  -- ── 対象の行（編集か新規か） ───────────────────────────────
  if target_day_id is not null then
    select * into day from public.performance_days
     where id = target_day_id and deleted_at is null
     for update;
    if not found or day.organization_id <> org then
      return jsonb_build_object('ok', false, 'reason', 'day_not_found');
    end if;
    -- 本人・日付は動かせない（別の日にしたいなら新しく作る）
    if day.member_id <> target_member_id or day.work_date <> target_work_date then
      return jsonb_build_object('ok', false, 'reason', 'identity_change_not_allowed');
    end if;
  else
    -- 同じ人・同じ日が既にあるなら、新規ではなくそれを編集する
    select * into day from public.performance_days
     where organization_id = org
       and member_id = target_member_id
       and work_date = target_work_date
       and deleted_at is null
     for update;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'duplicate_day', 'performance_day_id', day.id
      );
    end if;
  end if;

  created := day.id is null;

  -- ── 編集できる期間 ───────────────────────────────────────
  if not is_admin then
    if created then
      -- 新規登録: 3 日以内なら本人が出せる
      if days_ago > app.performance_submit_window_days() then
        return jsonb_build_object('ok', false, 'reason', 'submit_window_closed');
      end if;
    else
      -- 編集: 当日のみ本人が直せる
      if days_ago > 0 then
        return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
      end if;
    end if;
  end if;

  -- ── 明細の形 ────────────────────────────────────────────
  if target_entries is null or jsonb_typeof(target_entries) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
  end if;

  if target_worked = false and jsonb_array_length(target_entries) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'entries_without_work');
  end if;

  if jsonb_array_length(target_entries) > 50 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_entries');
  end if;

  -- 先に全件を検査する（途中で失敗して一部だけ保存されるのを避ける）
  for entry in select * from jsonb_array_elements(target_entries) loop
    idx := idx + 1;

    select * into v_carrier from public.performance_carriers
     where id = (entry ->> 'carrier_id')::uuid and organization_id = org;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'carrier_not_found', 'index', idx);
    end if;

    select * into v_site from public.performance_sites
     where id = (entry ->> 'site_id')::uuid
       and organization_id = org
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'site_not_found', 'index', idx);
    end if;

    -- 複合外部キーでも弾かれるが、利用者に直せる理由を返すためここで見る
    if v_site.carrier_id <> v_carrier.id then
      return jsonb_build_object('ok', false, 'reason', 'site_carrier_mismatch', 'index', idx);
    end if;

    -- クライアントは会社設定で使う会社だけ必須（028）。使わない会社では受け取っても保存しない
    if use_client then
      if nullif(entry ->> 'client_id', '') is null then
        return jsonb_build_object('ok', false, 'reason', 'client_required', 'index', idx);
      end if;
      select * into v_client from public.partners
       where id = (entry ->> 'client_id')::uuid
         and organization_id = org
         and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
      end if;
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used_by_carrier', 'index', idx);
    end if;
  end loop;

  -- ── 稼働日を作る / 直す ──────────────────────────────────
  if created then
    insert into public.performance_days
      (organization_id, member_id, work_date, worked, note, created_by, updated_by)
    values
      (org, target_member_id, target_work_date, target_worked,
       nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
    returning * into day;
  else
    -- 明細を先に消すのは、worked を false に落とすときにトリガへ掛からないため
    delete from public.performance_entries where performance_day_id = day.id;

    update public.performance_days
       set worked     = target_worked,
           note       = nullif(btrim(coalesce(target_note, '')), ''),
           updated_by = auth.uid()
     where id = day.id
    returning * into day;
  end if;

  -- ── 明細を入れ直す ───────────────────────────────────────
  for entry in select * from jsonb_array_elements(target_entries) loop
    insert into public.performance_entries (
      organization_id, performance_day_id, carrier_id, site_id, client_id,
      mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      case when use_client then nullif(entry ->> 'client_id', '')::uuid end,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      auth.uid(), auth.uid()
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'performance_day_id', day.id,
    'created', created,
    'entry_count', jsonb_array_length(target_entries)
  );
end;
$$;

comment on function app.save_performance_day is
  '稼働日と実績明細をまとめて保存する。明細は全削除 → 再挿入。編集は当日のみ本人、未提出の過去日の新規登録は 3 日以内なら本人。クライアントは会社設定 performance_client_enabled のときだけ必須（028）。';
