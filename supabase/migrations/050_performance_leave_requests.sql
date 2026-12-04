-- =============================================================================
-- 050. 希望休の申請（Vertex の 049・ADR 0035 を 2026-12-04 に元本へ移した。ADR 0037）
--
-- 【元本に入れた理由（利用者の指示 2026-12-04）】
--   シフト表とスプレッドシートの連携（051）を元本と Vertex の両方に入れるため、その前提の希望休も元本に入れる。
--   内容は Vertex の 049 と同じ。できることの一覧（capabilities_all）は、元本の 049（シフトの取り込み）に
--   performance.leave を足したもの（30 項目）。
--
-- 以下は Vertex の 049 の説明（そのまま）。
--
-- 【利用者の指示 2026-11-16】
--   「Vertex 用に希望休の申請が日報欄からできるようにするのと、その申請をカレンダー欄の横に
--    対応済みと未対応でわけ、役職ごとで対応できるようにしたいです」「元本はいじらなくていいです」
--   確かめたこと: 対応 = 承認・却下（承認するとその日を本人の出勤予定から外す）／
--   日付を複数選んで 1 回で申請（理由は任意。対応は 1 日ずつ）／対応できるのは新しい項目を付けた役職／
--   締め切りを設ける（翌月分は前月の決めた日まで）
--
-- 会社ごとの切り替えは会社設定（どの会社にも決まった値を入れない）:
--   performance_leave_request_enabled       … 希望休を使うか（既定 false）
--   performance_leave_request_deadline_day  … 締め切り。「その月の希望休は前月の N 日まで」（既定なし = 締め切りなし）
--
-- 1 行 = 1 人の 1 日。まとめて出した申請は batch_id でつながる。
-- 承認すると performance_submission_exceptions に「この日は対象外（希望休）」を入れる
-- （曜日で決める人もシフト制の人も、同じ仕組みで提出対象から外れる。019・023）。
-- 何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. できること「希望休に対応する」（役職で付ける。既定は管理者以上 = 実質オーナー）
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
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

-- -----------------------------------------------------------------------------
-- 2. 表
-- -----------------------------------------------------------------------------

create table if not exists public.performance_leave_requests (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  leave_date      date not null,
  -- まとめて出した申請のまとまり（同じ回に出した日は同じ値）
  batch_id        uuid not null,
  reason          text,

  status          text not null default 'pending'
                  check (status in ('pending', 'approved', 'rejected')),
  decided_by      uuid references public.users (id),
  decided_at      timestamptz,
  -- 却下の理由（却下では必須）。承認のひとことにも使える
  decision_note   text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references public.users (id),
  updated_by uuid references public.users (id),

  constraint performance_leave_requests_decided
    check ((status = 'pending') = (decided_at is null))
);

comment on table public.performance_leave_requests is
  '希望休の申請（1 行 = 1 人の 1 日。049・ADR 0035）。承認すると提出対象から外す例外を入れる。';

-- 同じ人の同じ日は、未対応か承認済みが 1 件だけ（却下された日は出し直せる）
create unique index if not exists performance_leave_requests_open_unique
  on public.performance_leave_requests (organization_id, member_id, leave_date)
  where status in ('pending', 'approved');

create index if not exists performance_leave_requests_status_idx
  on public.performance_leave_requests (organization_id, status, leave_date);

drop trigger if exists performance_leave_requests_updated_at on public.performance_leave_requests;
create trigger performance_leave_requests_updated_at
  before update on public.performance_leave_requests
  for each row execute function app.set_updated_at();

alter table public.performance_leave_requests enable row level security;
alter table public.performance_leave_requests force row level security;
revoke all on public.performance_leave_requests from anon, authenticated;
-- 書き込みは関数だけ（締め切り・重複・承認の反映を 1 か所で確かめるため）
grant select on public.performance_leave_requests to authenticated;

-- 見えるのは本人の分と、希望休に対応する人
drop policy if exists performance_leave_requests_select on public.performance_leave_requests;
create policy performance_leave_requests_select on public.performance_leave_requests
  for select to authenticated
  using (
    (select app.has_capability(organization_id, 'performance.leave'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- -----------------------------------------------------------------------------
-- 3. 申請する（本人）
-- -----------------------------------------------------------------------------

create or replace function app.submit_leave_request(
  target_organization_id uuid,
  target_dates date[],
  target_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org         uuid := target_organization_id;
  me          uuid;
  enabled     boolean;
  deadline    integer;
  today       date := (now() at time zone 'Asia/Tokyo')::date;
  d           date;
  month_start date;
  batch       uuid := gen_random_uuid();
  added       integer := 0;
  skipped     date[] := '{}';
  clean       date[];
  limit_date  date;
begin
  me := app.current_member_id(org);
  if me is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  enabled := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                        where organization_id = org and key = 'performance_leave_request_enabled'), false);
  if not enabled then
    return jsonb_build_object('ok', false, 'reason', 'leave_disabled');
  end if;
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  select array_agg(distinct x order by x) into clean from unnest(coalesce(target_dates, '{}')) as x where x is not null;
  if clean is null or array_length(clean, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_dates');
  end if;
  if array_length(clean, 1) > 62 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_dates');
  end if;

  deadline := (select (value #>> '{}')::integer from public.organization_settings
                where organization_id = org and key = 'performance_leave_request_deadline_day');

  foreach d in array clean loop
    -- 今日より前と、1 年より先は受け付けない
    if d < today or d > today + 366 then
      return jsonb_build_object('ok', false, 'reason', 'date_out_of_range', 'date', d);
    end if;
    -- 締め切り: その月の希望休は前月の N 日まで（N 日を過ぎたら出せない）
    if deadline is not null and deadline between 1 and 28 then
      month_start := date_trunc('month', d)::date;
      limit_date := (month_start - interval '1 month')::date + (deadline - 1);
      if today > limit_date then
        return jsonb_build_object('ok', false, 'reason', 'past_deadline', 'date', d, 'deadline', limit_date);
      end if;
    end if;
  end loop;

  foreach d in array clean loop
    -- すでに未対応・承認済みの日は飛ばす（二重に出さない）
    if exists (select 1 from public.performance_leave_requests
                where organization_id = org and member_id = me and leave_date = d
                  and status in ('pending', 'approved')) then
      skipped := skipped || d;
      continue;
    end if;
    insert into public.performance_leave_requests
      (organization_id, member_id, leave_date, batch_id, reason, created_by, updated_by)
    values
      (org, me, d, batch, nullif(btrim(coalesce(target_reason, '')), ''), auth.uid(), auth.uid());
    added := added + 1;
  end loop;

  return jsonb_build_object('ok', true, 'added', added, 'skipped', to_jsonb(skipped), 'batch_id', batch);
end;
$$;

comment on function app.submit_leave_request is
  '希望休を申請する（本人。049）。会社設定で有効な会社だけ。締め切り・重複を確かめる。';

-- -----------------------------------------------------------------------------
-- 4. 承認・却下する（希望休に対応する人）
-- -----------------------------------------------------------------------------

create or replace function app.decide_leave_request(
  target_request_id uuid,
  target_approve boolean,
  target_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  req        public.performance_leave_requests%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  note       text := nullif(btrim(coalesce(target_note, '')), '');
  existing   uuid;
begin
  select * into req from public.performance_leave_requests where id = target_request_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'request_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role from app.current_member(req.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'request_not_found');
  end if;
  if not app.has_capability(req.organization_id, 'performance.leave') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 自分の希望休は自分で決めない（オーナーは最終の判断者なので除く）
  if req.member_id = actor_id and actor_role <> 'owner' then
    return jsonb_build_object('ok', false, 'reason', 'self_decision');
  end if;
  if req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'already_decided');
  end if;
  if not coalesce(target_approve, false) and note is null then
    return jsonb_build_object('ok', false, 'reason', 'note_required');
  end if;

  update public.performance_leave_requests
     set status = case when target_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_note = note,
         updated_by = auth.uid()
   where id = req.id;

  -- 承認: その日を本人の提出対象から外す（出勤予定に入っていた日も外れる）
  if target_approve then
    select id into existing from public.performance_submission_exceptions
     where organization_id = req.organization_id and member_id = req.member_id
       and work_date = req.leave_date and deleted_at is null;
    if existing is null then
      insert into public.performance_submission_exceptions
        (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
      values
        (req.organization_id, req.member_id, req.leave_date, false, '希望休（承認）', auth.uid(), auth.uid());
    else
      update public.performance_submission_exceptions
         set is_required = false, note = '希望休（承認）', updated_by = auth.uid()
       where id = existing;
    end if;
  end if;

  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (
    req.organization_id, auth.uid(),
    case when target_approve then 'leave_request.approved' else 'leave_request.rejected' end,
    'performance_leave_request', req.id::text,
    jsonb_build_object('status', 'pending', 'member_id', req.member_id, 'leave_date', req.leave_date),
    jsonb_build_object('status', case when target_approve then 'approved' else 'rejected' end, 'note', note)
  );

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.decide_leave_request is
  '希望休を承認・却下する（049）。「希望休に対応する」の人。承認すると提出対象から外す。自分の分はオーナーのほかは決められない。';

-- -----------------------------------------------------------------------------
-- 5. 画面・API から呼ぶ入口と権限
-- -----------------------------------------------------------------------------

create or replace function public.submit_leave_request(target_organization_id uuid, target_dates date[], target_reason text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.submit_leave_request(target_organization_id, target_dates, target_reason);
$$;

create or replace function public.decide_leave_request(target_request_id uuid, target_approve boolean, target_note text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.decide_leave_request(target_request_id, target_approve, target_note);
$$;

revoke execute on function app.submit_leave_request(uuid, date[], text) from public, anon;
revoke execute on function public.submit_leave_request(uuid, date[], text) from public, anon;
revoke execute on function app.decide_leave_request(uuid, boolean, text) from public, anon;
revoke execute on function public.decide_leave_request(uuid, boolean, text) from public, anon;
grant execute on function app.submit_leave_request(uuid, date[], text) to authenticated;
grant execute on function public.submit_leave_request(uuid, date[], text) to authenticated;
grant execute on function app.decide_leave_request(uuid, boolean, text) to authenticated;
grant execute on function public.decide_leave_request(uuid, boolean, text) to authenticated;
