-- =============================================================================
-- 044. 交通費の備考と、メンバーのよみがな（2026-11-03）
--
-- 【利用者の指示 2026-11-03】
--   「交通費の欄に備考欄をつけたしイレギュラーを書き込めるようにする」
--   「実績一覧で全体を個別表示しているが生産性の高順とあいうえお順など切り替えれるようにする」
--
-- 1. 交通費の備考
--    経費の note（備考）をそのまま使う（交通費も経費の 1 行のため。新しい列は作らない）。
--    app.save_transport_expenses が行ごとの note を受け取る（200 文字まで）。
--    行に note のキーが無いとき（実績の登録から保存するとき）は、入っている備考を変えない。
--    本文は 043 の定義そのまま（has_capability の判定を含む）。備考の行だけを足した。
--
-- 2. メンバーのよみがな（display_name_kana）
--    あいうえお順に並べるため。漢字の名前は、文字の並びだけでは読みの順にならない。
--    直すのはメンバーの表示名と同じくオーナー（organization_members の update の RLS）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

alter table public.organization_members
  add column if not exists display_name_kana text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organization_members_display_name_kana_length') then
    alter table public.organization_members
      add constraint organization_members_display_name_kana_length
      check (display_name_kana is null or (btrim(display_name_kana) <> '' and char_length(display_name_kana) <= 50));
  end if;
end;
$$;

comment on column public.organization_members.display_name_kana is
  'よみがな（044）。実績の社員別などを、あいうえお順に並べるときに使う。';

-- -----------------------------------------------------------------------------
-- 交通費の備考
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.save_transport_expenses(target_member_id uuid, target_rows jsonb, target_submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  note_        text;
  has_note     boolean;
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
  if not app.has_capability(org, 'expense.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.has_capability(org, 'expense.approve');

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

  -- 備考の長さは、1 行も書く前にまとめて確かめる（途中の行まで保存されて止まることが無いように。044）
  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    note_ := nullif(btrim(coalesce(row_ ->> 'note', '')), '');
    if note_ is not null and char_length(note_) > 200 then
      return jsonb_build_object('ok', false, 'reason', 'note_too_long', 'used_on', row_ ->> 'used_on');
    end if;
  end loop;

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
    -- 備考（いつもと違う日の事情。044）。キーが無いとき（実績の登録から保存するとき）は、入っている備考を変えない
    has_note     := row_ ? 'note';
    note_        := nullif(btrim(coalesce(row_ ->> 'note', '')), '');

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
             note                  = case when has_note then note_ else existing.note end,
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
      transport_site_id, transport_destination, transport_route, transport_round_trip, note,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_, note_,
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
$function$;
