-- =============================================================================
-- 019. 実績の提出対象を「日単位」で上書きする
--
-- 【なぜ必要になったか】
--   018 の提出設定は「人 × 曜日」までしか決められない。
--   出勤曜日が固定の人はこれで足りるが、シフトが不定の人には効かない。
--   その人たちは休みの日がすべて「未提出」として並び、
--   提出状況の画面が「赤いだけで何も分からない画面」になる。
--
--   実際の運用でも、移植元のシステムでは「稼働なし」の提出が 1 件も無く、
--   休みの日は提出しない運用になっていた（2026-10-06 に先方へ確認）。
--   曜日の設定だけでは、この実態を受け止められない。
--
-- 【何を足すか】
--   管理者が「この人の この日 は対象／対象外」と決められる例外を 1 行で持つ。
--   前もって決める（事前）ことも、あとから直す（事後）こともできる。
--   曜日の設定より強い。例外がある日は、曜日を見ない。
--
-- 【なぜ提出設定の表に持たせないか】
--   提出設定は「人ごとに 1 行」である。日単位の都合をその行に混ぜると、
--   1 行に何日分もの情報が入り、曜日の設定と例外の区別がつかなくなる。
--   別の表にすると、例外は「足された分だけ」存在し、消せば元の設定に戻る。
--
-- 【実績そのものとは別物】
--   ここで「対象外」にしても、実績の記録は 1 件も変わらない。
--   変わるのは提出状況の見え方だけである。
--   対象外にした日に実績が登録されたら、それはそのまま集計に入る。
-- =============================================================================

create table public.performance_submission_exceptions (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,
  work_date       date not null,

  -- true  … この日は提出対象にする（曜日の設定で外れていても対象にする）
  -- false … この日は提出対象から外す（休み・有給・研修など）
  is_required     boolean not null,

  -- 「有給」「研修」など、あとから判断の根拠を追えるようにする
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  deleted_at      timestamptz
);

comment on table public.performance_submission_exceptions is
  '実績の提出対象を日単位で上書きする例外。曜日の設定より強い。シフトが不定の人のために管理者が事前・事後どちらでも操作できる。';

comment on column public.performance_submission_exceptions.is_required is
  'true = この日は対象にする、false = この日は対象から外す。曜日の設定を上書きする。';

-- 1 人 1 日 1 件。取り消した（論理削除した）ものは数えない。
create unique index performance_submission_exception_unique
  on public.performance_submission_exceptions (organization_id, member_id, work_date)
  where deleted_at is null;

-- 提出状況の画面は「その日の全員分」を引く
create index performance_submission_exception_date_idx
  on public.performance_submission_exceptions (organization_id, work_date)
  where deleted_at is null;

create trigger performance_submission_exceptions_set_updated_at
  before update on public.performance_submission_exceptions
  for each row execute function app.set_updated_at();

alter table public.performance_submission_exceptions enable row level security;
alter table public.performance_submission_exceptions force row level security;

revoke all on public.performance_submission_exceptions from anon, authenticated;
grant select, insert, update on public.performance_submission_exceptions to authenticated;

-- 本人も「自分のこの日は提出しなくてよい」と知る必要があるため、閲覧は全メンバー
create policy performance_submission_exceptions_select
  on public.performance_submission_exceptions
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy performance_submission_exceptions_insert
  on public.performance_submission_exceptions
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy performance_submission_exceptions_update
  on public.performance_submission_exceptions
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));


-- =============================================================================
-- 保存（admin 以上）
--
-- 【取り消しも同じ入口にする】
--   target_clear = true なら論理削除して、曜日の設定に戻す。
--   「例外を消す」専用の関数を別に作ると、権限の確認が 2 か所に散る。
-- =============================================================================

create or replace function app.set_submission_exception(
  target_member_id uuid,
  target_work_date date,
  target_is_required boolean,
  target_note text,
  target_clear boolean default false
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
  exception_id uuid;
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
  if app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;

  -- 取り消し: 例外を消して、曜日の設定に戻す
  if target_clear then
    update public.performance_submission_exceptions
       set deleted_at = now(), updated_by = auth.uid()
     where organization_id = org
       and member_id = target_member_id
       and work_date = target_work_date
       and deleted_at is null
    returning id into exception_id;

    if exception_id is null then
      return jsonb_build_object('ok', false, 'reason', 'exception_not_found');
    end if;

    return jsonb_build_object('ok', true, 'cleared', true, 'exception_id', exception_id);
  end if;

  if target_is_required is null then
    return jsonb_build_object('ok', false, 'reason', 'is_required_required');
  end if;

  -- 取り消し済みの行が残っていると部分一意インデックスをすり抜けて
  -- 同じ日の例外が 2 行になる。先に生かし直す。
  update public.performance_submission_exceptions
     set is_required = target_is_required,
         note        = nullif(btrim(coalesce(target_note, '')), ''),
         deleted_at  = null,
         updated_by  = auth.uid()
   where organization_id = org
     and member_id = target_member_id
     and work_date = target_work_date
  returning id into exception_id;

  if exception_id is null then
    insert into public.performance_submission_exceptions
      (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
    values
      (org, target_member_id, target_work_date, target_is_required,
       nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
    returning id into exception_id;
  end if;

  return jsonb_build_object('ok', true, 'cleared', false, 'exception_id', exception_id);
end;
$$;

comment on function app.set_submission_exception is
  '提出対象を日単位で上書きする（admin 以上）。target_clear = true で例外を取り消し、曜日の設定に戻す。';

create or replace function public.set_submission_exception(
  target_member_id uuid, target_work_date date,
  target_is_required boolean, target_note text, target_clear boolean default false
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.set_submission_exception(target_member_id, target_work_date,
                                      target_is_required, target_note, target_clear);
$$;

revoke execute on function app.set_submission_exception(uuid, date, boolean, text, boolean)
  from public, anon;
revoke execute on function public.set_submission_exception(uuid, date, boolean, text, boolean)
  from public, anon;
grant execute on function app.set_submission_exception(uuid, date, boolean, text, boolean)
  to authenticated;
grant execute on function public.set_submission_exception(uuid, date, boolean, text, boolean)
  to authenticated;
