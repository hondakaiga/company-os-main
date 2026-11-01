-- =============================================================================
-- 042. 現場ごとの週の区切り（週ごとに開始日・終了日を直す）（ADR 0029）
--
-- 【利用者の指示 2026-11-01】
--   「現場ごとで祝日や休日が週で変わるため週の始まりと終わりの認識が異なります。
--    そのため現場単位で週の開始と終了を選択できるようにしたいです。
--    実績が基本的に当日入力なので過去のも自由自在に変更できるようにしたいです。」
--   （週ごとに開始日・終了日を直す形を選んだ）
--
-- 【持ち方】
--   現場の「週のはじまり」の曜日（029）で決まる週を「基本の週」とし、その初日（week_of）ごとに
--   実際の初日（start_date）だけを持つ。週の終わりは「次の週の初日の前日」。
--   こうすると週と週のあいだに隙間も重なりもできない（終わりを動かすと、次の週の初日も一緒に動く）。
--   行が無い週は基本どおり。基本に戻すときは start_date = week_of にする（行は消さない。削除の権限は作らない）。
--   実際の初日は、基本の初日から前後 6 日以内（それより動かすと週の順番が入れ替わる）。
--   前後の週と順番が崩れないこと（どの週も 1 日以上あること）はアプリが確かめる（domain/weekly.ts）。
--
-- 【誰が触れるか】
--   読むのは会社のメンバー全員（週次の集計に使う）。直すのは admin 以上（実績のマスタと同じ）。
--   過去の週も直せる（集計は読むたびに計算し直すので、直した時点から過去の週次の数字も変わる）。
--
-- 何度流しても同じ結果になるように書く。
-- =============================================================================

create table if not exists public.performance_site_weeks (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  site_id         uuid not null references public.performance_sites (id) on delete restrict,
  -- 基本の週の初日（現場の「週のはじまり」の曜日の日）
  week_of         date not null,
  -- 実際の初日
  start_date      date not null,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  constraint performance_site_weeks_unique unique (site_id, week_of),
  constraint performance_site_weeks_near check (start_date between week_of - 6 and week_of + 6)
);

comment on table public.performance_site_weeks is
  '現場ごとの週の区切り（042）。基本の週の初日（week_of）ごとの実際の初日。週の終わりは次の週の初日の前日。行の無い週は基本どおり。';

create index if not exists performance_site_weeks_org_idx
  on public.performance_site_weeks (organization_id, site_id, week_of);

drop trigger if exists performance_site_weeks_set_updated_at on public.performance_site_weeks;
create trigger performance_site_weeks_set_updated_at
  before update on public.performance_site_weeks
  for each row execute function app.set_updated_at();

alter table public.performance_site_weeks enable row level security;
alter table public.performance_site_weeks force row level security;

revoke all on public.performance_site_weeks from anon, authenticated;
grant select, insert, update on public.performance_site_weeks to authenticated;

drop policy if exists performance_site_weeks_select on public.performance_site_weeks;
create policy performance_site_weeks_select on public.performance_site_weeks
  for select to authenticated
  using ((select app.is_member(organization_id)));

-- 現場が同じ会社のものであることも確かめる（ほかの会社の現場の週を作らせない）
drop policy if exists performance_site_weeks_insert on public.performance_site_weeks;
create policy performance_site_weeks_insert on public.performance_site_weeks
  for insert to authenticated
  with check (
    (select app.has_role(organization_id, 'admin'))
    and exists (
      select 1 from public.performance_sites s
       where s.id = site_id and s.organization_id = performance_site_weeks.organization_id
    )
  );

drop policy if exists performance_site_weeks_update on public.performance_site_weeks;
create policy performance_site_weeks_update on public.performance_site_weeks
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check (
    (select app.is_member(organization_id))
    and exists (
      select 1 from public.performance_sites s
       where s.id = site_id and s.organization_id = performance_site_weeks.organization_id
    )
  );
