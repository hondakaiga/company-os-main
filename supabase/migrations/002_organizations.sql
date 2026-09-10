-- =============================================================================
-- 002_organizations.sql
--   組織・ユーザー・所属・部署・会社設定と、RLS の判定関数
--
-- 【設計の中心】
--   1 環境に 1 組織しか入らない運用だが、スキーマは最初からマルチテナント。
--   全業務テーブルに organization_id を持たせ、RLS で分離する（要件 0-2）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- organizations
-- -----------------------------------------------------------------------------

create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  legal_name  text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint organizations_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$')
);

comment on table public.organizations is '企業。会社名以外の会社固有情報は organization_settings に置く。';
comment on column public.organizations.slug is '受領請求書の転送先アドレス等に使う識別子。';

create trigger organizations_set_updated_at
  before update on public.organizations
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- users（auth.users のプロフィール）
-- -----------------------------------------------------------------------------

create table public.users (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  display_name text,
  avatar_url   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table public.users is 'Supabase Auth のユーザープロフィール。組織への所属は organization_members が持つ。';

create trigger users_set_updated_at
  before update on public.users
  for each row execute function app.set_updated_at();

-- Google ログイン成功時にプロフィールを作成・更新する。
-- 【重要】このトリガはプロフィールを作るだけであり、利用許可は与えない。
--         organization_members に登録がなければ、RLS により何も見えない（要件 4-1）。
create or replace function app.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, email, display_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do update
    set email        = excluded.email,
        display_name = coalesce(excluded.display_name, public.users.display_name),
        avatar_url   = coalesce(excluded.avatar_url, public.users.avatar_url),
        updated_at   = now();

  -- 招待済み（invited_email で登録され、まだ user_id が紐付いていない）メンバーを
  -- このユーザーに紐付ける。招待されていなければ何も起きない。
  update public.organization_members m
     set user_id = new.id,
         updated_at = now()
   where m.user_id is null
     and lower(m.invited_email) = lower(new.email)
     and m.deleted_at is null;

  return new;
end;
$$;

-- 途中で失敗したときに貼り直せるよう、作る前に落とす。
drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created
  after insert or update of email on auth.users
  for each row execute function app.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- departments
-- -----------------------------------------------------------------------------

create table public.departments (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  parent_id       uuid references public.departments (id),
  sort_order      integer not null default 0,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),
  unique (organization_id, name)
);

create index departments_org_idx on public.departments (organization_id) where deleted_at is null;

create trigger departments_set_updated_at
  before update on public.departments
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- organization_members
-- -----------------------------------------------------------------------------

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid references public.users (id) on delete set null,
  invited_email   text not null,
  display_name    text,
  role            app.member_role not null default 'member',
  department_id   uuid references public.departments (id),
  employee_code   text,
  is_active       boolean not null default true,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  created_by      uuid references public.users (id),
  updated_by      uuid references public.users (id),

  -- 同じ組織に同じメールアドレスを二重登録しない
  unique (organization_id, invited_email),
  -- 同じ組織に同じユーザーを二重登録しない
  unique (organization_id, user_id)
);

comment on table public.organization_members is
  '所属とロール。user_id が NULL の行は「招待済み・未ログイン」。'
  ' 初回 Google ログイン時に invited_email が一致すると user_id が紐付く（要件 4-1）。';

create index organization_members_user_idx
  on public.organization_members (user_id)
  where deleted_at is null and is_active;

create trigger organization_members_set_updated_at
  before update on public.organization_members
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- RLS の判定関数
--
-- 【SECURITY DEFINER である理由】
--   organization_members 自身の RLS ポリシーからこの関数を呼ぶと無限再帰する。
--   SECURITY DEFINER にして RLS を迂回させることで再帰を断ち切る。
--
-- 【呼び出し側は必ず (select ...) で包むこと】
--   ポリシー内で素に呼ぶと行ごとに評価されるが、(select ...) で包むと
--   PostgreSQL が InitPlan として 1 回だけ評価する。
-- -----------------------------------------------------------------------------

create or replace function app.current_user_id()
returns uuid
language sql
stable
as $$
  select auth.uid();
$$;

create or replace function app.is_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
  );
$$;

comment on function app.is_member is '呼び出し元ユーザーが指定組織の有効なメンバーか。RLS の SELECT/INSERT 判定に使う。';

create or replace function app.has_role(org uuid, min_role app.member_role)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
       and app.role_rank(m.role) >= app.role_rank(min_role)
  );
$$;

comment on function app.has_role is '呼び出し元ユーザーが指定組織で min_role 以上の権限を持つか。';

create or replace function app.current_member_id(org uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id
    from public.organization_members m
   where m.organization_id = org
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;
$$;

create or replace function app.member_role_of(org uuid)
returns app.member_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.role
    from public.organization_members m
   where m.organization_id = org
     and m.user_id = auth.uid()
     and m.is_active
     and m.deleted_at is null
   limit 1;
$$;

-- 組織の全データを閲覧できるか。
--   viewer は「閲覧のみ」ロールなので全件を見られる。
--   member は申請者ロールなので自分の分だけ（要件 4-3）。
create or replace function app.can_view_all(org uuid)
returns boolean
language sql
stable
as $$
  select app.member_role_of(org) in ('viewer', 'admin', 'owner');
$$;

comment on function app.can_view_all is
  'viewer / admin / owner は組織の全件を閲覧できる。member は自分の分のみ（要件 4-3）。';

revoke execute on function app.is_member(uuid) from public;
revoke execute on function app.member_role_of(uuid) from public;
revoke execute on function app.can_view_all(uuid) from public;
grant execute on function app.member_role_of(uuid) to authenticated;
grant execute on function app.can_view_all(uuid) to authenticated;
revoke execute on function app.has_role(uuid, app.member_role) from public;
revoke execute on function app.current_member_id(uuid) from public;
grant execute on function app.is_member(uuid) to authenticated;
grant execute on function app.has_role(uuid, app.member_role) to authenticated;
grant execute on function app.current_member_id(uuid) to authenticated;
grant execute on function app.role_rank(app.member_role) to authenticated;

-- -----------------------------------------------------------------------------
-- organization_settings
--   会社固有情報の置き場。コードにハードコードしないための受け皿（要件 0-4）。
-- -----------------------------------------------------------------------------

create table public.organization_settings (
  organization_id uuid not null references public.organizations (id) on delete restrict,
  key             text not null,
  value           jsonb not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.users (id),
  primary key (organization_id, key)
);

comment on table public.organization_settings is
  '会社ごとの設定。key の一覧と型は src/modules/organizations/settings.ts が正本。';

create trigger organization_settings_set_updated_at
  before update on public.organization_settings
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------

alter table public.organizations         enable row level security;
alter table public.users                 enable row level security;
alter table public.departments           enable row level security;
alter table public.organization_members  enable row level security;
alter table public.organization_settings enable row level security;

alter table public.organizations         force row level security;
alter table public.departments           force row level security;
alter table public.organization_members  force row level security;
alter table public.organization_settings force row level security;

-- 既定の権限を剥奪してから、必要なものだけ付与する（default deny）
revoke all on public.organizations, public.users, public.departments,
              public.organization_members, public.organization_settings
  from anon, authenticated;

-- organizations : 自組織のみ閲覧。変更は owner。
grant select on public.organizations to authenticated;
grant update on public.organizations to authenticated;

create policy organizations_select on public.organizations
  for select to authenticated
  using ((select app.is_member(id)));

create policy organizations_update on public.organizations
  for update to authenticated
  using ((select app.has_role(id, 'owner')))
  with check ((select app.is_member(id)));

-- users : 自分自身と、同じ組織のメンバーのプロフィールを閲覧できる。
grant select on public.users to authenticated;
grant update on public.users to authenticated;

create policy users_select_self on public.users
  for select to authenticated
  using (id = (select auth.uid()));

create policy users_select_same_org on public.users
  for select to authenticated
  using (
    exists (
      select 1
        from public.organization_members me
        join public.organization_members other
          on other.organization_id = me.organization_id
       where me.user_id = (select auth.uid())
         and me.is_active and me.deleted_at is null
         and other.user_id = public.users.id
         and other.deleted_at is null
    )
  );

create policy users_update_self on public.users
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- departments : 閲覧は全メンバー、変更は admin 以上。
grant select, insert, update on public.departments to authenticated;

create policy departments_select on public.departments
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy departments_insert on public.departments
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'admin')));

create policy departments_update on public.departments
  for update to authenticated
  using ((select app.has_role(organization_id, 'admin')))
  with check ((select app.is_member(organization_id)));

-- organization_members : 閲覧は全メンバー、変更は owner のみ（要件 4-3）。
grant select, insert, update on public.organization_members to authenticated;

create policy organization_members_select on public.organization_members
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy organization_members_insert on public.organization_members
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'owner')));

create policy organization_members_update on public.organization_members
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

-- organization_settings : 閲覧は全メンバー、変更は owner のみ。
grant select, insert, update on public.organization_settings to authenticated;

create policy organization_settings_select on public.organization_settings
  for select to authenticated
  using ((select app.is_member(organization_id)));

create policy organization_settings_insert on public.organization_settings
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'owner')));

create policy organization_settings_update on public.organization_settings
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  with check ((select app.is_member(organization_id)));

-- DELETE はどのテーブルにも許可しない。ポリシーが無い＝誰も削除できない。
