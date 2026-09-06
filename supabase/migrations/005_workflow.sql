-- =============================================================================
-- 005_workflow.sql
--   承認基盤（経費・請求書・将来の稟議で共用する）
--
-- 【Phase 1 は 1 段階承認】
--   workflow_steps は多段階に拡張できる形で用意するが、
--   Phase 1 では admin 以上による 1 段階承認のみを実装する。
-- =============================================================================

create table public.workflows (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  -- 'expense' | 'invoice' | 将来の 'request' など
  target_type     text not null,
  name            text not null,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, target_type, name)
);

create trigger workflows_set_updated_at
  before update on public.workflows
  for each row execute function app.set_updated_at();

create table public.workflow_steps (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  workflow_id     uuid not null references public.workflows (id) on delete cascade,
  step_no         integer not null,
  name            text not null,
  -- このステップを実行できる最低ロール
  required_role   app.member_role not null default 'admin',
  created_at      timestamptz not null default now(),
  unique (workflow_id, step_no)
);

-- 承認の履歴。target_type / target_id で経費・請求書の双方を指す。
create table public.approvals (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              bigint generated always as identity primary key,
  target_type     text not null,
  target_id       uuid not null,
  step_no         integer not null default 1,
  approver_id     uuid not null references public.organization_members (id),
  action          app.approval_action not null,
  comment         text,
  acted_at        timestamptz not null default now()
);

comment on table public.approvals is '承認・差戻し・却下の履歴。追記のみ。';

create index approvals_target_idx on public.approvals (organization_id, target_type, target_id, acted_at desc);

-- 承認履歴は書き換えない
create trigger approvals_append_only
  before update or delete on public.approvals
  for each row execute function app.reject_mutation();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.workflows      enable row level security;
alter table public.workflow_steps enable row level security;
alter table public.approvals      enable row level security;

alter table public.workflows      force row level security;
alter table public.workflow_steps force row level security;
alter table public.approvals      force row level security;

revoke all on public.workflows, public.workflow_steps, public.approvals
  from anon, authenticated;

grant select, insert, update on public.workflows      to authenticated;
grant select, insert, update on public.workflow_steps to authenticated;
grant select                 on public.approvals      to authenticated;

create policy workflows_select on public.workflows
  for select to authenticated using ((select app.is_member(organization_id)));
create policy workflows_insert on public.workflows
  for insert to authenticated with check ((select app.has_role(organization_id, 'owner')));
create policy workflows_update on public.workflows
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

create policy workflow_steps_select on public.workflow_steps
  for select to authenticated using ((select app.is_member(organization_id)));
create policy workflow_steps_insert on public.workflow_steps
  for insert to authenticated with check ((select app.has_role(organization_id, 'owner')));
create policy workflow_steps_update on public.workflow_steps
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

-- 承認履歴の記録はサーバー側（Server Action）から service_role で行う。
-- クライアントに INSERT を許すと、承認していないのに履歴だけ残せてしまう。
create policy approvals_select on public.approvals
  for select to authenticated using ((select app.is_member(organization_id)));
