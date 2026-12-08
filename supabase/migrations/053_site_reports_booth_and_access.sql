-- =============================================================================
-- 053. 店舗の実績: ブースの欄と、見る・直す人の権限（2026-12-08。ADR 0041。Vertex の 054 と同じ）
--
-- 【利用者の指示 2026-12-08】
--   「店舗ごとのフォームで新規とMNPだけ入力欄を二つ設けて全体とブースの二つにして欲しいです。
--    ただ全体の中にブースの数字がある感じなので足したりはせずに数字だけ出す感じになります」
--   「編集できるのは権限がある人のみです。閲覧も権限つきで全員が見えるのは避けてください」
--   確かめたこと: 入れるのは全員可能、見られる人は役職で分ける
--
-- 【この migration ですること】
--   1. MNP と新規に「うちブース」の列を足す（全体に含まれる数。足し合わせない。ブース ≦ 全体）
--   2. できることに 2 つ足す（30 → 32 項目）
--        performance.store_view … 店舗の実績を見る（入力欄の数字・「全体」の店舗別・「店舗」タブ）
--        performance.store_edit … 店舗の実績を直す（入力済みの日の上書き・過去の日の入力）。見るも一緒に付く
--      役職の無い人の既定は管理者以上（047 の app.capability_default のとおり）
--   3. 見えるのは store_view の人だけにする（052 では会社の全員だった）
--   4. app.save_site_report を作り直す
--        まだ入っていない日 … 実績を登録できる人なら誰でも（今日と、個人の新規登録と同じ日数まで）
--        入力済みの日の上書き・それより前の日 … store_edit の人だけ
--
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ブースの列
-- -----------------------------------------------------------------------------

alter table public.performance_site_reports
  add column if not exists mnp_booth_count integer not null default 0,
  add column if not exists new_booth_count integer not null default 0;

alter table public.performance_site_reports
  drop constraint if exists performance_site_reports_booth_range;
alter table public.performance_site_reports
  add constraint performance_site_reports_booth_range check (
    mnp_booth_count between 0 and 99999 and new_booth_count between 0 and 99999
    and mnp_booth_count <= mnp_count and new_booth_count <= new_count
  );

comment on column public.performance_site_reports.mnp_booth_count is
  'MNP のうちブースの数（053）。mnp_count（全体）に含まれる。足し合わせない';
comment on column public.performance_site_reports.new_booth_count is
  '新規のうちブースの数（053）。new_count（全体）に含まれる。足し合わせない';

-- -----------------------------------------------------------------------------
-- 2. できることの一覧と引き継ぎ（050 の内容に 2 つ足す）
-- -----------------------------------------------------------------------------

create or replace function app.capabilities_all()
returns text[]
language sql
immutable
as $$
  select array[
    'expense.create', 'expense.view_all', 'expense.approve', 'expense.proxy', 'settlement.execute',
    'invoice.create', 'invoice.view_all', 'invoice.send', 'invoice.payment',
    'received_invoice.create', 'received_invoice.manage',
    'performance.create', 'performance.view_all', 'performance.proxy', 'performance.submission',
    'performance.shift', 'performance.leave',
    'performance.store_view', 'performance.store_edit',
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'expense.proxy', 'settlement.execute']::text[])
      or (cap = 'expense.create' and caps && array['expense.approve', 'expense.proxy']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send', 'invoice.payment']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[])
      or (cap = 'email.view' and caps && array['invoice.send']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.create' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.shift' and caps && array['performance.submission']::text[])
      -- 店舗の実績を直す人は、直す前の数字が見えないと直せない（053）
      or (cap = 'performance.store_view' and caps && array['performance.store_edit']::text[])
      -- 明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
      or (cap = 'payslip.view_all' and caps && array['payslip.manage', 'payroll.year_end']::text[])
      or (cap = 'payroll.profile' and caps && array['payslip.manage', 'payroll.year_end']::text[]);
$$;

-- -----------------------------------------------------------------------------
-- 3. 見えるのは「店舗の実績を見る」の人だけ
-- -----------------------------------------------------------------------------

drop policy if exists performance_site_reports_select on public.performance_site_reports;
create policy performance_site_reports_select on public.performance_site_reports
  for select to authenticated
  using ((select app.has_capability(organization_id, 'performance.store_view')));

-- -----------------------------------------------------------------------------
-- 4. 入れる・直す（052 の作り直し）
--   target_counts に mnp_booth・new_booth（全体に含まれる数）を足した
-- -----------------------------------------------------------------------------

create or replace function app.save_site_report(
  target_site_id uuid,
  target_work_date date,
  target_counts jsonb,
  target_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  site      public.performance_sites%rowtype;
  carrier   public.performance_carriers%rowtype;
  previous  public.performance_site_reports%rowtype;
  enabled   boolean;
  item      text;
  n         integer;
  counts    jsonb := '{}'::jsonb;
  note_     text := nullif(btrim(coalesce(target_note, '')), '');
  saved_id  uuid;
  can_edit  boolean;
  booth     integer;
begin
  select * into site from public.performance_sites where id = target_site_id and deleted_at is null;
  if not found or not app.is_member(site.organization_id) then
    return jsonb_build_object('ok', false, 'reason', 'site_not_found');
  end if;

  enabled := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                        where organization_id = site.organization_id and key = 'performance_store_reports_enabled'), false);
  if not enabled then
    return jsonb_build_object('ok', false, 'reason', 'disabled');
  end if;
  -- 直せる人（入力済みの日の上書き・過去の日）と、入れられる人（まだ入っていない日）（053）
  can_edit := app.has_capability(site.organization_id, 'performance.store_edit');
  if not can_edit and not app.has_capability(site.organization_id, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_work_date is null or target_work_date < date '2020-01-01' then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  if not can_edit
     and app.today_jst() - target_work_date > app.performance_submit_window_days() then
    return jsonb_build_object('ok', false, 'reason', 'window_closed');
  end if;

  if target_counts is null or jsonb_typeof(target_counts) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'counts_invalid');
  end if;
  if note_ is not null and char_length(note_) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'note_too_long');
  end if;

  select * into carrier from public.performance_carriers where id = site.carrier_id;

  -- 10 項目を確かめる（数・範囲・店舗のキャリアで使う項目か）
  foreach item in array array['mnp', 'new', 'up', 'card', 'denki', 'hikari', 'extra1', 'extra2', 'extra3', 'extra4'] loop
    if target_counts ? item and jsonb_typeof(target_counts -> item) not in ('number', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item);
    end if;
    begin
      n := coalesce((target_counts ->> item)::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item);
    end;
    if n < 0 or n > 99999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'item', item);
    end if;
    if n > 0 and not coalesce((to_jsonb(carrier) ->> ('uses_' || item))::boolean, false) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used', 'item', item);
    end if;
    counts := counts || jsonb_build_object(item, n);
  end loop;

  -- うちブース（MNP・新規だけ。全体に含まれる数なので、全体を超えない。053）
  foreach item in array array['mnp', 'new'] loop
    if target_counts ? (item || '_booth') and jsonb_typeof(target_counts -> (item || '_booth')) not in ('number', 'null') then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item || '_booth');
    end if;
    begin
      booth := coalesce((target_counts ->> (item || '_booth'))::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'counts_invalid', 'item', item || '_booth');
    end;
    if booth < 0 or booth > 99999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'item', item || '_booth');
    end if;
    if booth > (counts ->> item)::int then
      return jsonb_build_object('ok', false, 'reason', 'booth_over_total', 'item', item || '_booth');
    end if;
    counts := counts || jsonb_build_object(item || '_booth', booth);
  end loop;

  select * into previous from public.performance_site_reports
   where site_id = site.id and work_date = target_work_date
   for update;

  -- 入力済みの日を直せるのは「店舗の実績を直す」の人だけ（053。前の数字も見せない）
  if previous.id is not null and not can_edit then
    return jsonb_build_object('ok', false, 'reason', 'already_entered');
  end if;

  insert into public.performance_site_reports (
    organization_id, site_id, carrier_id, work_date,
    mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
    extra1_count, extra2_count, extra3_count, extra4_count,
    mnp_booth_count, new_booth_count,
    note, created_by, updated_by
  ) values (
    site.organization_id, site.id, site.carrier_id, target_work_date,
    (counts ->> 'mnp')::int, (counts ->> 'new')::int, (counts ->> 'up')::int,
    (counts ->> 'card')::int, (counts ->> 'denki')::int, (counts ->> 'hikari')::int,
    (counts ->> 'extra1')::int, (counts ->> 'extra2')::int, (counts ->> 'extra3')::int, (counts ->> 'extra4')::int,
    (counts ->> 'mnp_booth')::int, (counts ->> 'new_booth')::int,
    note_, auth.uid(), auth.uid()
  )
  on conflict (site_id, work_date) do update set
    carrier_id = excluded.carrier_id,
    mnp_count = excluded.mnp_count, new_count = excluded.new_count, up_count = excluded.up_count,
    card_count = excluded.card_count, denki_count = excluded.denki_count, hikari_count = excluded.hikari_count,
    extra1_count = excluded.extra1_count, extra2_count = excluded.extra2_count,
    extra3_count = excluded.extra3_count, extra4_count = excluded.extra4_count,
    mnp_booth_count = excluded.mnp_booth_count, new_booth_count = excluded.new_booth_count,
    note = excluded.note, updated_by = auth.uid()
  -- 直せない人が同時に入れたときに上書きしない（先に入った方を残す）
  where can_edit
  returning id into saved_id;

  if saved_id is null then
    return jsonb_build_object('ok', false, 'reason', 'already_entered');
  end if;

  -- 上書きしたら、前の数字と入れた人を残す（誰がいつ何を何に変えたか）
  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (
    site.organization_id, auth.uid(),
    case when previous.id is null then 'performance.site_report_created' else 'performance.site_report_updated' end,
    'performance_site', site.id::text,
    case when previous.id is null then null else jsonb_build_object(
      'work_date', previous.work_date, 'note', previous.note, 'updated_by', previous.updated_by,
      'counts', jsonb_build_object(
        'mnp', previous.mnp_count, 'new', previous.new_count, 'up', previous.up_count,
        'card', previous.card_count, 'denki', previous.denki_count, 'hikari', previous.hikari_count,
        'extra1', previous.extra1_count, 'extra2', previous.extra2_count,
        'extra3', previous.extra3_count, 'extra4', previous.extra4_count,
        'mnp_booth', previous.mnp_booth_count, 'new_booth', previous.new_booth_count)) end,
    jsonb_build_object('work_date', target_work_date, 'note', note_, 'counts', counts)
  );

  return jsonb_build_object('ok', true, 'id', saved_id, 'overwritten', previous.id is not null);
end;
$$;

comment on function app.save_site_report is
  '店舗（現場）の 1 日の実績を入れる・直す（052・053）。まだ入っていない日は実績を登録できる人なら誰でも。入力済みの日・過去の日は「店舗の実績を直す」の人だけ。上書きした前の数字は監査ログに残す。';
