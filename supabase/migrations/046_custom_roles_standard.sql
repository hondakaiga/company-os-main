-- =============================================================================
-- 046. 役職を標準の機能にする（鍵をやめる。2026-11-09）
--
-- 【利用者の指示 2026-11-09】
--   「役職は鍵にはしません。基本に組み込み各自編集にします」
--   （前段: 「基本的に全顧客それぞれの役職オプションを構築する必要があると見ています」）
--
-- 043 では、役職（organization_roles）は鍵 custom_roles のある会社だけで効いた。
-- これを、どの会社でもオーナーが作れて、付けた役職がそのまま効くようにする。
--   - app.has_capability: 役職を付けた人は、鍵の有無にかかわらず役職で決める
--   - organization_roles の作る・直す: 鍵の条件を外す（オーナーだけ、は残す）
--
-- 鍵の仕組み（organization_licenses・app.has_feature）は残す。今は鍵で出し分ける機能は無いが、
-- これから有料の機能を作るときに使うため（ADR 0030 の 1）。入っている鍵の行もそのまま。
-- 何度流しても同じ結果になる。
-- =============================================================================

create or replace function app.has_capability(org uuid, cap text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.organization_members m
      left join public.organization_roles r
        on r.organization_id = m.organization_id
       and r.id = m.custom_role_id
     where m.organization_id = org
       and m.user_id = auth.uid()
       and m.is_active
       and m.deleted_at is null
       and case
             when m.role = 'owner' then true
             -- 役職を付けた人は役職で決める（046 で鍵の条件を外した）。止めた役職は何もできない
             when m.custom_role_id is not null
               then coalesce(r.is_active and app.role_grants(r.capabilities, cap), false)
             else app.capability_default(m.role, cap)
           end
  );
$$;

comment on function app.has_capability is
  '呼び出し元がその会社でその操作をしてよいか（043・046）。owner は常に可。役職があれば役職で、それ以外はロールの既定で決める。';

revoke execute on function app.has_capability(uuid, text) from public;
grant execute on function app.has_capability(uuid, text) to authenticated;

-- 作る・直すのはオーナーだけ（鍵の条件は外す）
drop policy if exists organization_roles_insert on public.organization_roles;
create policy organization_roles_insert on public.organization_roles
  for insert to authenticated
  with check ((select app.has_role(organization_id, 'owner')));

drop policy if exists organization_roles_update on public.organization_roles;
create policy organization_roles_update on public.organization_roles
  for update to authenticated
  using ((select app.has_role(organization_id, 'owner')))
  -- 書き換えた後の行でも同じ条件（organization_id を書き換えて、自分がオーナーでない会社へ移させない）
  with check ((select app.has_role(organization_id, 'owner')));
