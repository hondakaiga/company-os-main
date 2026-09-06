-- =============================================================================
-- 004_audit.sql
--   監査ログ（要件 10-1 / 11-2）
--
-- 【追記のみ】
--   更新・削除を 3 重に禁止する。
--     1. 権限（GRANT）で UPDATE / DELETE を与えない
--     2. RLS ポリシーを作らない
--     3. トリガで例外を投げる（service_role からの操作も止める）
-- =============================================================================

create table public.audit_logs (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              bigint generated always as identity primary key,
  actor_user_id   uuid references public.users (id),
  -- 'invoice.sent' / 'expense.approved' / 'settlement.executed' のような文字列
  action          text not null,
  target_type     text not null,
  target_id       text,
  before          jsonb,
  after           jsonb,
  ip              inet,
  user_agent      text,
  created_at      timestamptz not null default now()
);

comment on table public.audit_logs is
  '監査ログ。追記のみ。誰が・いつ・何を・どう変更したかを記録する（要件 10-1）。';

comment on column public.audit_logs.action is
  '記録必須の操作: 請求書の送信/予約承認/破棄、経費の承認/差戻し/却下、精算の実行、'
  '組織設定の変更、メンバーの追加・削除・ロール変更。';

create index audit_logs_org_created_idx on public.audit_logs (organization_id, created_at desc);
create index audit_logs_target_idx      on public.audit_logs (organization_id, target_type, target_id);
create index audit_logs_actor_idx       on public.audit_logs (organization_id, actor_user_id, created_at desc);

-- 更新・削除を物理的に拒否する
create trigger audit_logs_append_only
  before update or delete on public.audit_logs
  for each row execute function app.reject_mutation();

alter table public.audit_logs enable row level security;
alter table public.audit_logs force row level security;

revoke all on public.audit_logs from anon, authenticated;

-- 閲覧は admin 以上。書き込みはサーバー側（Server Action）から行うため
-- authenticated には INSERT も与えず、service_role 経由で記録する。
grant select on public.audit_logs to authenticated;

create policy audit_logs_select on public.audit_logs
  for select to authenticated
  using ((select app.has_role(organization_id, 'admin')));

-- UPDATE / DELETE のポリシーは作らない（＝誰も変更・削除できない）
