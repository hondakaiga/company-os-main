-- =============================================================================
-- 029. 実績のマスタ: キャリア＋会社名の組み合わせ・削除・現場の週のはじまり
--
-- 【利用者の指示 2026-10-23】
--   - キャリアの「コード」を「キャリア」、「表示名」を「会社名」と呼ぶ。
--     同じキャリアでも会社名が違えば別の行として登録できる（キャリア＋会社名＋現場の
--     3 つが全部同じときだけ重複として断る。現場の一意は従来どおり「行＋現場名」）。
--   - キャリア（会社名の行）と現場を削除できる。削除すると、その現場で登録した
--     過去の実績の明細も消す（データを軽くするため。利用者が選択）。
--     マスタの行そのものは、交通費（会計の記録）が参照しているため論理削除にする。
--     監査ログ（操作の記録）は改ざん防止のため消さない。
--   - 現場ごとに「週のはじまり（曜日）」を入れる（週次の集計に使う）。
--     既存の現場は未設定（null）。画面で入れるまで週次の集計には出ない。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

-- 1. キャリア: 論理削除の列と、一意の条件を「キャリア＋会社名」にする
alter table public.performance_carriers
  add column if not exists deleted_at timestamptz;

drop index if exists public.performance_carriers_code_unique;

create unique index if not exists performance_carriers_code_name_unique
  on public.performance_carriers (organization_id, code, name)
  where deleted_at is null;

comment on column public.performance_carriers.code is
  'キャリア（画面の呼び名。例 docomo）。同じキャリアでも会社名（name）が違えば別の行。';
comment on column public.performance_carriers.name is
  '会社名（画面の呼び名）。キャリア＋会社名の組み合わせで一意。';

-- 2. 現場: 週のはじまり
alter table public.performance_sites
  add column if not exists week_start text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'performance_sites_week_start_valid'
  ) then
    alter table public.performance_sites
      add constraint performance_sites_week_start_valid
      check (week_start is null or week_start in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'));
  end if;
end;
$$;

comment on column public.performance_sites.week_start is
  '週次の集計で、この現場の週が始まる曜日（mon〜sun）。未設定の現場は週次の集計に出ない。';

-- 3. 削除（現場、またはキャリア＝会社名の行）
--
--   実績の明細を物理削除し、マスタの行は論理削除する。
--   実行できるのは admin 以上（マスタの管理と同じ）。
create or replace function app.delete_performance_master(target_kind text, target_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org        uuid;
  removed    integer := 0;
  sites_gone integer := 0;
begin
  if target_kind = 'site' then
    select organization_id into org from public.performance_sites
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'carrier' then
    select organization_id into org from public.performance_carriers
     where id = target_id and deleted_at is null
     for update;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;

  if org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not app.has_role(org, 'admin') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  if target_kind = 'site' then
    delete from public.performance_entries
     where organization_id = org and site_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
    sites_gone := 1;
  else
    delete from public.performance_entries
     where organization_id = org and carrier_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where carrier_id = target_id and organization_id = org and deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  end if;

  return jsonb_build_object('ok', true, 'deleted_entries', removed, 'deleted_sites', sites_gone);
end;
$$;

comment on function app.delete_performance_master is
  '実績の現場、またはキャリア（会社名の行）を削除する。実績の明細は物理削除、マスタは論理削除。admin 以上。';

create or replace function public.delete_performance_master(target_kind text, target_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_performance_master(target_kind, target_id);
$$;

revoke execute on function app.delete_performance_master(text, uuid) from public, anon;
revoke execute on function public.delete_performance_master(text, uuid) from public, anon;
grant execute on function app.delete_performance_master(text, uuid) to authenticated;
grant execute on function public.delete_performance_master(text, uuid) to authenticated;
