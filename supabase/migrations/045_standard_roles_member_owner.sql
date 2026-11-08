-- =============================================================================
-- 045. 標準のロールをメンバーとオーナーの 2 つにする。給与明細はオーナーだけ（2026-11-08）
--
-- 【利用者の指示 2026-11-08】
--   「標準のメンバーロールをメンバーとオーナーのみにしてください。
--    そこから各社でカスタマイズをお願いする方がいい気がします」
--   「給与明細の閲覧はオーナーのみにしてください」（本人は自分の分を見られる、を確認済み）
--
-- 1. 給与明細（payslip.manage: 作る・送る・全員分を見る）の既定を owner だけにする
--    本人が自分の分を見るのは今までどおり（payslips の RLS。025 / 027）。
--    役職（有料オプション。ADR 0030）で給与の担当を付けることはできる。
--
-- 2. 今いる「管理者」「閲覧のみ」の人を移す
--    - 役職の鍵がある会社: 同じことができる役職を作って付ける（給与明細は外す）。
--      誰の権限も、給与明細のほかは変わらない
--        管理者   → 役職「管理者」: 会社設定と給与明細のほかのすべて
--        閲覧のみ → 役職「閲覧のみ」: 経費・請求書・実績の全員分を見る
--    - 鍵の無い会社: メンバーにする（承認・精算などはオーナーが行う。必要ならオーナーにする）
--    移したことは監査ログに残す（member.role_migrated。操作した人は空 = 仕組みの変更）。
--
-- 3. 画面・API から「管理者」「閲覧のみ」を付けられないようにする（トリガ app.guard_standard_roles）
--    鍵の無い会社が、API から admin を付けて有料の「役職」と同じことをするのを止めるため
--    （会社設定のスイッチをやめて鍵にしたのと同じ理由。ADR 0025・0030）。
--    DB の管理者（SQL Editor・2 社目の立ち上げ・検証データ）は今までどおり付けられる。
--    admin / viewer の値そのものは残す（enum を変えると、全ポリシー・関数を作り直すことになるため）。
--
-- 何度流しても同じ結果になるように書く（2 回目は移す人がいないので何もしない）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 既定の権限: 給与明細はオーナーだけ
-- -----------------------------------------------------------------------------

create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all')
      then role in ('viewer', 'admin', 'owner')
    when cap in ('expense.create', 'invoice.create', 'received_invoice.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    -- 会社設定と、給与明細（作る・送る・全員分を見る）はオーナーだけ（045）
    when cap in ('organization.manage', 'payslip.manage')
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- -----------------------------------------------------------------------------
-- 2. 今いる「管理者」「閲覧のみ」の人を移す
-- -----------------------------------------------------------------------------

do $$
declare
  org         record;
  admin_role  uuid;
  viewer_role uuid;
  role_name   text;
  moved       record;
begin
  for org in
    select distinct organization_id
      from public.organization_members
     where role in ('admin', 'viewer')
  loop
    admin_role := null;
    viewer_role := null;

    if app.has_feature(org.organization_id, 'custom_roles') then
      -- 管理者と同じことができる役職（会社設定・給与明細のほか）
      if exists (select 1 from public.organization_members
                  where organization_id = org.organization_id and role = 'admin') then
        role_name := '管理者';
        if exists (select 1 from public.organization_roles
                    where organization_id = org.organization_id and name = role_name) then
          role_name := '管理者（標準から移行）';
        end if;
        insert into public.organization_roles (organization_id, name, capabilities, sort_order)
        values (
          org.organization_id,
          role_name,
          array(
            select cap from unnest(app.capabilities_all()) as cap
             where cap not in ('organization.manage', 'payslip.manage')
          ),
          coalesce((select max(sort_order) + 10 from public.organization_roles
                     where organization_id = org.organization_id), 10)
        )
        returning id into admin_role;
      end if;

      -- 閲覧のみと同じことができる役職（経費・請求書・実績の全員分を見る）
      if exists (select 1 from public.organization_members
                  where organization_id = org.organization_id and role = 'viewer') then
        role_name := '閲覧のみ';
        if exists (select 1 from public.organization_roles
                    where organization_id = org.organization_id and name = role_name) then
          role_name := '閲覧のみ（標準から移行）';
        end if;
        insert into public.organization_roles (organization_id, name, capabilities, sort_order)
        values (
          org.organization_id,
          role_name,
          array['expense.view_all', 'invoice.view_all', 'performance.view_all']::text[],
          coalesce((select max(sort_order) + 10 from public.organization_roles
                     where organization_id = org.organization_id), 10)
        )
        returning id into viewer_role;
      end if;
    end if;

    for moved in
      update public.organization_members m
         set role = 'member',
             custom_role_id = case m.role when 'admin' then admin_role when 'viewer' then viewer_role end
        from (select id, role as old_role from public.organization_members
               where organization_id = org.organization_id and role in ('admin', 'viewer')) old
       where m.id = old.id
      returning m.id, m.organization_id, old.old_role, m.custom_role_id
    loop
      insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
      values (
        moved.organization_id,
        null,
        'member.role_migrated',
        'organization_member',
        moved.id::text,
        jsonb_build_object('role', moved.old_role, 'custom_role_id', null),
        jsonb_build_object('role', 'member', 'custom_role_id', moved.custom_role_id,
                           'reason', '標準のロールをメンバーとオーナーの 2 つにした（045）')
      );
    end loop;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. 画面・API から「管理者」「閲覧のみ」を付けられないようにする
-- -----------------------------------------------------------------------------

create or replace function app.guard_standard_roles()
returns trigger
language plpgsql
as $$
begin
  -- 画面・API（authenticated）からだけ止める。DB の管理者（SQL Editor など）は今までどおり
  if current_user = 'authenticated'
     and new.role in ('admin', 'viewer')
     and (tg_op = 'INSERT' or new.role is distinct from old.role) then
    raise exception '標準のロールは「メンバー」と「オーナー」です。その間の権限は「役職」で作ってください。'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists organization_members_standard_roles on public.organization_members;
create trigger organization_members_standard_roles
  before insert or update of role on public.organization_members
  for each row execute function app.guard_standard_roles();

comment on function app.guard_standard_roles() is
  '標準のロールはメンバーとオーナーの 2 つ（045・ADR 0031）。画面・API から admin / viewer を付けさせない。';
