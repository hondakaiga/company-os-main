-- =============================================================================
-- 026. LINE 通知（段 1）
--
-- 【何をするものか】
--   公式アカウントから本人の LINE へ通知を送る。一方向の送信だけを扱う。
--   LINE から申請する（LIFF）・LINE でログインする、は別の段で足す。
--
-- 【紐付けは本人にやってもらう】
--   管理者が全員の LINE ID を集めて回る運用は現実的でない。
--   本人がアプリで 6 桁の連携コードを出し、公式アカウントのトークに送る。
--   Webhook がコードを照合して紐付ける。管理者の手は一切要らない。
--
-- 【LINE のユーザー ID は会社ごとに違う】
--   同じ人でも、公式アカウントが変われば別の ID になる（チャネル単位）。
--   そのため ID は「組織 × LINE ユーザー」で一意にする。
--
-- 【無料枠を越えない】
--   公式アカウントの無料プランは月 200 通まで。越えると送れずに止まる。
--   送った通数を 1 通ずつ記録し、上限に達したら送信をやめて記録だけ残す。
--   気づかないうちに有料プランが必要な状態になることを防ぐ。
--
-- 【通知の失敗で業務を止めない】
--   通知は業務の付随物であって、業務そのものではない。
--   送れなくても経費の承認や請求書の発行は成立する。
--   そのため送信記録は「失敗」も含めて残し、呼び出し側は先へ進む。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 状態
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'line_account_status') then
    create type app.line_account_status as enum (
      'pending',  -- 連携コードを出したが、まだ届いていない
      'linked',   -- 紐付け済み。通知が届く
      'unlinked', -- 本人か管理者が解除した
      'blocked'   -- 公式アカウントをブロックされた（送っても届かない）
    );
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'app' and t.typname = 'line_message_status') then
    create type app.line_message_status as enum (
      'sent',    -- 送れた
      'failed',  -- 送ろうとして失敗した
      'skipped'  -- 送らなかった（上限に達した・相手が未連携など）
    );
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- 2. メンバーと LINE の紐付け
-- -----------------------------------------------------------------------------

create table if not exists public.line_accounts (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  member_id       uuid not null references public.organization_members (id) on delete restrict,

  -- 紐付くまでは null。LINE 側のユーザー ID（U で始まる 33 文字）
  line_user_id    text,
  -- LINE に登録されている表示名。本人確認の目安として画面に出す
  display_name    text,

  status          app.line_account_status not null default 'pending',

  -- 6 桁の連携コード。使い終わったら消す（再利用させない）
  link_code       text,
  link_code_expires_at timestamptz,

  linked_at       timestamptz,
  unlinked_at     timestamptz,
  blocked_at      timestamptz,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 1 人につき 1 行
  unique (organization_id, member_id),

  constraint line_accounts_linked_has_user_id check (
    status <> 'linked' or line_user_id is not null
  )
);

comment on table public.line_accounts is
  'メンバーと LINE の紐付け。本人が出した 6 桁のコードを公式アカウントのトークへ送ると紐付く。';

comment on column public.line_accounts.line_user_id is
  'LINE のユーザー ID。同じ人でも公式アカウント（チャネル）が違えば別の ID になるため、組織ごとに一意にする。';

-- 同じ LINE ユーザーを 2 人のメンバーに紐付けない
create unique index if not exists line_accounts_user_unique
  on public.line_accounts (organization_id, line_user_id)
  where line_user_id is not null;

-- Webhook はコードだけを手がかりに探す。期限切れは呼び出し側で弾く
create unique index if not exists line_accounts_link_code_unique
  on public.line_accounts (link_code)
  where link_code is not null;

drop trigger if exists line_accounts_set_updated_at on public.line_accounts;
create trigger line_accounts_set_updated_at
  before update on public.line_accounts
  for each row execute function app.set_updated_at();


-- -----------------------------------------------------------------------------
-- 3. 送信の記録
--
--   無料枠の管理に使うため、送れなかったものも含めて 1 通 1 行で残す。
-- -----------------------------------------------------------------------------

create table if not exists public.line_messages (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),

  line_account_id uuid references public.line_accounts (id) on delete restrict,
  -- 何の出来事で送ったか。設定の on / off と同じ値を使う
  event_type      text not null,
  -- 送った本文。後から「何を送ったか」を確認できるようにする
  body            text not null,

  status          app.line_message_status not null,
  -- 失敗・見送りの理由
  reason          text,

  sent_at         timestamptz,
  created_at      timestamptz not null default now()
);

comment on table public.line_messages is
  'LINE の送信記録。無料枠（月 200 通）の管理に使うため、送れなかったものも残す。';

-- 月ごとの通数を数えるための索引
create index if not exists line_messages_month_idx
  on public.line_messages (organization_id, created_at desc);


-- -----------------------------------------------------------------------------
-- 4. RLS
--
--   本人は自分の紐付けを見られる。admin 以上は全員分を見られる。
--   書き込みはすべて SECURITY DEFINER の関数を通すため、
--   authenticated には INSERT / UPDATE を与えない。
-- -----------------------------------------------------------------------------

alter table public.line_accounts enable row level security;
alter table public.line_messages enable row level security;
alter table public.line_accounts force row level security;
alter table public.line_messages force row level security;

revoke all on public.line_accounts, public.line_messages from anon, authenticated;
grant select on public.line_accounts to authenticated;
grant select on public.line_messages to authenticated;

drop policy if exists line_accounts_select on public.line_accounts;
create policy line_accounts_select on public.line_accounts
  for select to authenticated
  using (
    (select app.has_role(organization_id, 'admin'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- 送信記録は admin 以上だけ。誰に何を送ったかは運用の情報
drop policy if exists line_messages_select on public.line_messages;
create policy line_messages_select on public.line_messages
  for select to authenticated
  using ((select app.has_role(organization_id, 'admin')));


-- =============================================================================
-- 5. 連携コードの発行（本人）
--
--   コードは 6 桁の数字。10 分で切れる。
--   桁数を増やしても打ち間違いが増えるだけなので、短い有効期限で守る。
-- =============================================================================

create or replace function app.issue_line_link_code(target_organization_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_id uuid;
  code     text;
  attempts integer := 0;
begin
  select member_id into actor_id from app.current_member(target_organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 万に一つの重複に備えて数回試す
  loop
    attempts := attempts + 1;
    code := lpad((floor(random() * 1000000))::integer::text, 6, '0');
    exit when not exists (select 1 from public.line_accounts where link_code = code);
    if attempts >= 10 then
      return jsonb_build_object('ok', false, 'reason', 'code_generation_failed');
    end if;
  end loop;

  insert into public.line_accounts (
    organization_id, member_id, status, link_code, link_code_expires_at, created_by, updated_by
  ) values (
    target_organization_id, actor_id, 'pending', code, now() + interval '10 minutes',
    auth.uid(), auth.uid()
  )
  on conflict (organization_id, member_id) do update
    set status               = 'pending',
        link_code            = excluded.link_code,
        link_code_expires_at = excluded.link_code_expires_at,
        updated_by           = auth.uid();

  return jsonb_build_object('ok', true, 'code', code, 'expires_in_minutes', 10);
end;
$$;

comment on function app.issue_line_link_code is
  '自分の LINE を紐付けるための 6 桁のコードを出す（10 分有効）。他人の分は出せない。';


-- =============================================================================
-- 6. 紐付け（Webhook から。service_role で呼ぶ）
-- =============================================================================

create or replace function app.link_line_account(
  target_code         text,
  target_line_user_id text,
  target_display_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  row_ public.line_accounts%rowtype;
begin
  if target_code is null or target_line_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_input');
  end if;

  select * into row_ from public.line_accounts
   where link_code = btrim(target_code)
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'code_not_found');
  end if;
  if row_.link_code_expires_at is null or row_.link_code_expires_at < now() then
    return jsonb_build_object('ok', false, 'reason', 'code_expired');
  end if;

  -- 同じ LINE が別のメンバーに紐付いていたら、そちらを先に外す。
  -- 端末の持ち主が変わった場合に、古い紐付けが残って誤送信するのを防ぐ。
  update public.line_accounts
     set line_user_id = null,
         status       = 'unlinked',
         unlinked_at  = now()
   where organization_id = row_.organization_id
     and line_user_id    = target_line_user_id
     and id <> row_.id;

  update public.line_accounts
     set line_user_id         = target_line_user_id,
         display_name         = nullif(btrim(coalesce(target_display_name, '')), ''),
         status               = 'linked',
         linked_at            = now(),
         unlinked_at          = null,
         blocked_at           = null,
         link_code            = null,
         link_code_expires_at = null
   where id = row_.id;

  return jsonb_build_object('ok', true, 'organization_id', row_.organization_id,
                            'member_id', row_.member_id);
end;
$$;

comment on function app.link_line_account is
  'Webhook から呼ぶ。コードが合えば紐付ける。使ったコードはその場で消す（再利用させない）。';


-- =============================================================================
-- 7. 解除とブロック
-- =============================================================================

create or replace function app.unlink_line_account(target_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  row_       public.line_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into row_ from public.line_accounts where member_id = target_member_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_linked');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(row_.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  -- 本人は自分の分を、admin 以上は全員分を外せる
  if actor_id <> target_member_id
     and app.role_rank(actor_role) < app.role_rank('admin') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  update public.line_accounts
     set line_user_id         = null,
         status               = 'unlinked',
         unlinked_at          = now(),
         link_code            = null,
         link_code_expires_at = null,
         updated_by           = auth.uid()
   where id = row_.id;

  return jsonb_build_object('ok', true);
end;
$$;

-- ブロックされたら送信をやめる。Webhook の unfollow から呼ぶ
create or replace function app.mark_line_blocked(target_line_user_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  affected integer;
begin
  update public.line_accounts
     set status     = 'blocked',
         blocked_at = now()
   where line_user_id = target_line_user_id
     and status = 'linked';

  get diagnostics affected = row_count;
  return jsonb_build_object('ok', true, 'updated', affected);
end;
$$;


-- =============================================================================
-- 8. 送信の記録と、今月の通数
--
--   無料枠の判断は「今月すでに何通送ったか」で行う。
--   日付は JST で数える（UTC で数えると月初と月末がずれる）。
-- =============================================================================

create or replace function app.line_sent_this_month(target_organization_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
    from public.line_messages
   where organization_id = target_organization_id
     and status = 'sent'
     and (created_at at time zone 'Asia/Tokyo')::date
         >= date_trunc('month', app.today_jst())::date;
$$;

comment on function app.line_sent_this_month is
  '今月すでに送った通数（JST）。無料枠 200 通に達したかの判断に使う。';

create or replace function app.record_line_message(
  target_organization_id uuid,
  target_line_account_id uuid,
  target_event_type      text,
  target_body            text,
  target_status          text,
  target_reason          text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_id uuid;
begin
  if target_status not in ('sent', 'failed', 'skipped') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_status');
  end if;

  insert into public.line_messages (
    organization_id, line_account_id, event_type, body, status, reason, sent_at
  ) values (
    target_organization_id, target_line_account_id, target_event_type, target_body,
    target_status::app.line_message_status,
    nullif(btrim(coalesce(target_reason, '')), ''),
    case when target_status = 'sent' then now() else null end
  )
  returning id into new_id;

  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;


-- -----------------------------------------------------------------------------
-- 9. public の入口と権限
--
--   本人が呼ぶのは「コードを出す」「解除する」の 2 つだけ。
--   紐付け・ブロック・記録は Webhook とサーバー側から service_role で呼ぶため、
--   authenticated には渡さない。
-- -----------------------------------------------------------------------------

create or replace function public.issue_line_link_code(target_organization_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.issue_line_link_code(target_organization_id);
$$;

create or replace function public.unlink_line_account(target_member_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.unlink_line_account(target_member_id);
$$;

-- Webhook とサーバー側から service_role で呼ぶもの。
-- Supabase のクライアントは public スキーマしか呼べないため、入口だけ用意する。
create or replace function public.link_line_account(
  target_code text, target_line_user_id text, target_display_name text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.link_line_account(target_code, target_line_user_id, target_display_name);
$$;

create or replace function public.mark_line_blocked(target_line_user_id text)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.mark_line_blocked(target_line_user_id);
$$;

create or replace function public.record_line_message(
  target_organization_id uuid, target_line_account_id uuid, target_event_type text,
  target_body text, target_status text, target_reason text default null
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.record_line_message(target_organization_id, target_line_account_id,
                                 target_event_type, target_body, target_status, target_reason);
$$;

revoke execute on function app.issue_line_link_code(uuid) from public, anon;
revoke execute on function public.issue_line_link_code(uuid) from public, anon;
grant execute on function app.issue_line_link_code(uuid) to authenticated;
grant execute on function public.issue_line_link_code(uuid) to authenticated;

revoke execute on function app.unlink_line_account(uuid) from public, anon;
revoke execute on function public.unlink_line_account(uuid) from public, anon;
grant execute on function app.unlink_line_account(uuid) to authenticated;
grant execute on function public.unlink_line_account(uuid) to authenticated;

-- 以下は service_role 専用。authenticated には渡さない
revoke execute on function app.link_line_account(text, text, text) from public, anon, authenticated;
revoke execute on function public.link_line_account(text, text, text)
  from public, anon, authenticated;
grant execute on function app.link_line_account(text, text, text) to service_role;
grant execute on function public.link_line_account(text, text, text) to service_role;

revoke execute on function app.mark_line_blocked(text) from public, anon, authenticated;
revoke execute on function public.mark_line_blocked(text) from public, anon, authenticated;
grant execute on function app.mark_line_blocked(text) to service_role;
grant execute on function public.mark_line_blocked(text) to service_role;

revoke execute on function app.record_line_message(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
revoke execute on function public.record_line_message(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function app.record_line_message(uuid, uuid, text, text, text, text)
  to service_role;
grant execute on function public.record_line_message(uuid, uuid, text, text, text, text)
  to service_role;
revoke execute on function app.line_sent_this_month(uuid) from public, anon;
grant execute on function app.line_sent_this_month(uuid) to authenticated;
