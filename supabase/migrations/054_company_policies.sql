-- =============================================================================
-- 054. 社内規定（PDF の保管と閲覧。2026-12-27。ADR 0044）
--
-- 【利用者の指示 2026-12-27】
--   「設定などの欄に社内規定や社宅規定を PDF で保管し社員等がいつでも閲覧できるようにしたい」
--   確かめたこと: 元本と導入先A社の両方に入れる／登録・差し替え・削除はオーナーだけ／
--   規定ごとに見られる人を選ぶ（全員か、選んだ人だけ）／差し替えても古い版は残さず、通知もしない
--
-- 【この migration ですること】
--   1. 表 company_policies（規定 1 件 = PDF 1 つ）と company_policy_viewers（見られる人）
--   2. 見られるかの判定 app.can_view_company_policy。RLS もこれを使う
--   3. 書き込みの関数（オーナーだけ）: 登録・直す（PDF の差し替えを含む）／消す
--   4. PDF を置く非公開バケット company-policies（Supabase のときだけ）。
--      会社の人向けの閲覧ポリシーは作らない。見る・置くはサーバーだけが行う
--      （見られる人を規定ごとに絞るので、バケットを会社の全員に開けると絞りが効かないため）
--   何度流しても同じ結果になる。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 表
-- -----------------------------------------------------------------------------

create table if not exists public.company_policies (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  description     text,
  -- all: 会社の全員 / selected: company_policy_viewers の人だけ（オーナーはいつでも見られる）
  visibility      text not null default 'all',
  -- バケット company-policies の中の場所。先頭は organization_id
  storage_path    text not null,
  file_name       text not null,
  file_size       bigint not null,
  file_updated_at timestamptz not null default now(),
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  constraint company_policies_title_length check (char_length(btrim(title)) between 1 and 100),
  constraint company_policies_description_length check (description is null or char_length(description) <= 500),
  constraint company_policies_visibility check (visibility in ('all', 'selected')),
  constraint company_policies_file_size check (file_size > 0 and file_size <= 26214400),
  constraint company_policies_path_org check (split_part(storage_path, '/', 1) = organization_id::text)
);

comment on table public.company_policies is '社内規定の PDF（054・ADR 0044）。オーナーが登録し、全員か選んだ人が見る。書き込みは関数だけ。';

create index if not exists company_policies_org_idx on public.company_policies (organization_id, title);

create table if not exists public.company_policy_viewers (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  policy_id       uuid not null references public.company_policies (id) on delete restrict,
  member_id       uuid not null references public.organization_members (id) on delete restrict,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  constraint company_policy_viewers_unique unique (policy_id, member_id)
);

comment on table public.company_policy_viewers is '社内規定を「選んだ人だけ」にしたときの、見られる人（054）。';

create index if not exists company_policy_viewers_policy_idx on public.company_policy_viewers (policy_id);
create index if not exists company_policy_viewers_member_idx on public.company_policy_viewers (member_id);

-- -----------------------------------------------------------------------------
-- 2. 見られるか
-- -----------------------------------------------------------------------------

create or replace function app.can_view_company_policy(target_policy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.company_policies p
     where p.id = target_policy_id
       and p.deleted_at is null
       and app.is_member(p.organization_id)
       and (
         p.visibility = 'all'
         or app.has_role(p.organization_id, 'owner')
         or exists (
           select 1 from public.company_policy_viewers v
            where v.policy_id = p.id
              and v.member_id = app.current_member_id(p.organization_id)
         )
       )
  );
$$;

comment on function app.can_view_company_policy is '社内規定を見られるか（054）。全員向け、またはオーナー、または見られる人に選ばれた人。';

revoke execute on function app.can_view_company_policy(uuid) from public, anon;
grant execute on function app.can_view_company_policy(uuid) to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['company_policies', 'company_policy_viewers'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_set_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row execute function app.set_updated_at()', t || '_set_updated_at', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    -- 書き込みは関数だけ（オーナーかを確かめるため）
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
  end loop;
end;
$$;

-- 規定: 見られる人だけ（消したものはオーナーにも出さない）
create policy company_policies_select on public.company_policies
  for select to authenticated using ((select app.can_view_company_policy(id)));

-- 見られる人の一覧: オーナーは全部、ほかの人は自分の行だけ
create policy company_policy_viewers_select on public.company_policy_viewers
  for select to authenticated using (
    (select app.has_role(organization_id, 'owner'))
    or member_id = (select app.current_member_id(organization_id))
  );

-- -----------------------------------------------------------------------------
-- 3. 書き込み（オーナーだけ）
-- -----------------------------------------------------------------------------

-- 登録（target_policy_id が null）または直す。PDF を差し替えるときだけ storage_path 以下を渡す。
-- 戻り値の replaced_path は差し替える前の PDF の場所（サーバーがバケットから消す）。
create or replace function app.save_company_policy(
  target_organization_id uuid,
  target_policy_id uuid,
  target_title text,
  target_description text,
  target_visibility text,
  target_viewer_ids uuid[],
  target_storage_path text,
  target_file_name text,
  target_file_size bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org        uuid := target_organization_id;
  title_     text := btrim(coalesce(target_title, ''));
  desc_      text := nullif(btrim(coalesce(target_description, '')), '');
  vis        text := coalesce(target_visibility, 'all');
  viewers    uuid[] := coalesce(target_viewer_ids, '{}');
  saved_id   uuid;
  old_path   text;
  has_file   boolean := target_storage_path is not null;
begin
  if not app.has_role(org, 'owner') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if char_length(title_) < 1 or char_length(title_) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'title_invalid');
  end if;
  if desc_ is not null and char_length(desc_) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'description_invalid');
  end if;
  if vis not in ('all', 'selected') then
    return jsonb_build_object('ok', false, 'reason', 'visibility_invalid');
  end if;
  if vis = 'selected' and cardinality(viewers) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'viewers_required');
  end if;
  -- 選んだ人は、この会社の在籍中のメンバーだけ
  if exists (
    select 1 from unnest(viewers) as v(member_id)
     where not exists (
       select 1 from public.organization_members m
        where m.id = v.member_id and m.organization_id = org and m.is_active and m.deleted_at is null
     )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'viewer_invalid');
  end if;
  if has_file then
    if split_part(target_storage_path, '/', 1) <> org::text
       or coalesce(target_file_size, 0) <= 0 or target_file_size > 26214400
       or char_length(btrim(coalesce(target_file_name, ''))) < 1 then
      return jsonb_build_object('ok', false, 'reason', 'file_invalid');
    end if;
  end if;

  if target_policy_id is null then
    if not has_file then
      return jsonb_build_object('ok', false, 'reason', 'file_required');
    end if;
    insert into public.company_policies
      (organization_id, title, description, visibility, storage_path, file_name, file_size, created_by, updated_by)
    values (org, title_, desc_, vis, target_storage_path, left(btrim(target_file_name), 200), target_file_size, auth.uid(), auth.uid())
    returning id into saved_id;
  else
    select storage_path into old_path from public.company_policies
     where id = target_policy_id and organization_id = org and deleted_at is null
     for update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    update public.company_policies
       set title = title_,
           description = desc_,
           visibility = vis,
           storage_path = case when has_file then target_storage_path else storage_path end,
           file_name = case when has_file then left(btrim(target_file_name), 200) else file_name end,
           file_size = case when has_file then target_file_size else file_size end,
           file_updated_at = case when has_file then now() else file_updated_at end,
           updated_by = auth.uid()
     where id = target_policy_id;
    saved_id := target_policy_id;
    if not has_file then
      old_path := null;
    end if;
  end if;

  -- 見られる人を入れ直す（全員向けなら空にする）
  delete from public.company_policy_viewers where policy_id = saved_id;
  if vis = 'selected' then
    insert into public.company_policy_viewers (organization_id, policy_id, member_id, created_by, updated_by)
    select org, saved_id, v.member_id, auth.uid(), auth.uid()
      from (select distinct unnest(viewers) as member_id) v;
  end if;

  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (org, auth.uid(),
          case when target_policy_id is null then 'company_policy.created' else 'company_policy.updated' end,
          'company_policy', saved_id::text, null,
          jsonb_build_object('title', title_, 'visibility', vis, 'viewers', cardinality(viewers), 'file_replaced', has_file));

  return jsonb_build_object('ok', true, 'id', saved_id, 'replaced_path', old_path);
end;
$$;

create or replace function app.delete_company_policy(target_policy_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org    uuid;
  title_ text;
  path_  text;
begin
  select organization_id, title, storage_path into org, title_, path_
    from public.company_policies where id = target_policy_id and deleted_at is null;
  if org is null or not app.is_member(org) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not app.has_role(org, 'owner') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  update public.company_policies set deleted_at = now(), updated_by = auth.uid() where id = target_policy_id;

  insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
  values (org, auth.uid(), 'company_policy.deleted', 'company_policy', target_policy_id::text,
          jsonb_build_object('title', title_, 'storage_path', path_), null);

  return jsonb_build_object('ok', true);
end;
$$;

comment on function app.save_company_policy is '社内規定を登録する・直す（054）。オーナーだけ。PDF を差し替えたときは前の場所を返す。';
comment on function app.delete_company_policy is '社内規定を消す（054）。オーナーだけ。一覧から消え、記録は監査ログに残る。';

create or replace function public.save_company_policy(
  target_organization_id uuid, target_policy_id uuid, target_title text, target_description text,
  target_visibility text, target_viewer_ids uuid[], target_storage_path text, target_file_name text, target_file_size bigint
)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.save_company_policy(target_organization_id, target_policy_id, target_title, target_description,
                                 target_visibility, target_viewer_ids, target_storage_path, target_file_name, target_file_size);
$$;
create or replace function public.delete_company_policy(target_policy_id uuid)
returns jsonb language sql security invoker set search_path = public, pg_temp as $$
  select app.delete_company_policy(target_policy_id);
$$;

revoke execute on function app.save_company_policy(uuid, uuid, text, text, text, uuid[], text, text, bigint) from public, anon;
revoke execute on function public.save_company_policy(uuid, uuid, text, text, text, uuid[], text, text, bigint) from public, anon;
grant execute on function app.save_company_policy(uuid, uuid, text, text, text, uuid[], text, text, bigint) to authenticated;
grant execute on function public.save_company_policy(uuid, uuid, text, text, text, uuid[], text, text, bigint) to authenticated;
revoke execute on function app.delete_company_policy(uuid) from public, anon;
revoke execute on function public.delete_company_policy(uuid) from public, anon;
grant execute on function app.delete_company_policy(uuid) to authenticated;
grant execute on function public.delete_company_policy(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. PDF を置く非公開バケット（Supabase のときだけ。素の PostgreSQL では何もしない）
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'storage スキーマがないため、社内規定のバケットは作りません（Supabase 以外の環境）';
    return;
  end if;
  begin
    execute $sql$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('company-policies', 'company-policies', false, 26214400, array['application/pdf'])
      on conflict (id) do update
        set public = false,
            file_size_limit = excluded.file_size_limit,
            allowed_mime_types = excluded.allowed_mime_types
    $sql$;
    raise notice 'ok  company-policies バケット（非公開・PDF だけ・25MB 上限。会社の人向けのポリシーは作らない）';
  exception when others then
    raise warning 'NG  company-policies バケットを作れませんでした: %。管理画面の Storage で、非公開・PDF だけ・25MB で作ってください', sqlerrm;
  end;
end;
$$;
