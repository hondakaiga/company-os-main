-- =============================================================================
-- 047. できること（Capability）を 17 → 28 に分ける（2026-11-09。ADR 0032）
--
-- 【利用者の指示 2026-11-09】
--   「役職は鍵にはしません。基本に組み込み各自編集にします」（046）
--   「なので操作を細かく分ける必要があると思います」→ 28 項目の案に「それで良いです、進めてください」
--
-- 各社が自分で役職を作るため、性格の違う操作を別々に付けられるようにする。
--
--   分けたもの（左が今までの項目）
--     expense.approve    → expense.approve（承認・差し戻し・却下） ＋ expense.proxy（ほかの人の経費・交通費を代わりに入れる）
--     invoice.send       → invoice.send（承認・送信・予約・破棄） ＋ invoice.payment（入金の記録・取り消し） ＋ email.view（メール送信の記録）
--     performance.manage → performance.proxy（代わりに登録・過去の修正・削除） ＋ performance.submission（提出設定・全員の出勤予定・対象外の日）
--     payslip.manage     → payslip.manage（作る・送る・訂正・破棄） ＋ payslip.view_all（全員分を見る）
--                          ＋ payroll.profile（人ごとの給与設定） ＋ payroll.year_end（年末調整・源泉徴収票の交付）
--     master.manage      → master.partners（取引先・支払条件） ＋ master.expense（経費の分類・部門）
--                          ＋ master.bank（会社の振込先） ＋ master.performance（実績のマスタ）
--     （新しく）          report.export（月次集計・CSV を出す。アプリの画面だけで使う。データの読み取りは「全員分を見る」の RLS のまま）
--
--   役職の無い人の既定は、分ける前と同じ結果（分けた項目は元の項目と同じロール）。
--   今ある役職は、同じことができるように付け替える（下の 2）。誰の権限も変わらない。
--
--   ポリシーと関数は、すべての migration を流した状態の定義（pg_policies・pg_get_functiondef）から
--   機械的に作り、判定の Capability だけを置き換えている（043 と同じやり方）。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 一覧・既定・引き継ぎ（アプリの src/modules/auth/domain/roles.ts と一致させる）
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
    'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end',
    'master.partners', 'master.expense', 'master.bank', 'master.performance',
    'audit.view', 'line.manage', 'report.export', 'email.view',
    'organization.manage'
  ]::text[];
$$;

create or replace function app.capability_default(role app.member_role, cap text)
returns boolean
language sql
immutable
as $$
  select case
    -- 「全員分を見る」と集計は viewer・admin・owner（これまでの can_view_all。member は自分の分だけ）
    when cap in ('expense.view_all', 'invoice.view_all', 'performance.view_all', 'report.export')
      then role in ('viewer', 'admin', 'owner')
    when cap in ('expense.create', 'invoice.create', 'received_invoice.create', 'performance.create')
      then app.role_rank(role) >= app.role_rank('member')
    -- 会社設定と給与（明細・全員分・人ごとの設定・年末調整）はオーナーだけ（045）
    when cap in ('organization.manage', 'payslip.view_all', 'payslip.manage', 'payroll.profile', 'payroll.year_end')
      then role = 'owner'
    when cap = any (app.capabilities_all())
      then app.role_rank(role) >= app.role_rank('admin')
    else false
  end;
$$;

-- 役職のできることに含まれるか。操作に要る「見る」「作る」は操作から引き継ぐ
--   （見られない画面で承認する、が起きないように。DB の関数は代理入力・交通費・送信の前に「作る」を確かめるため）
create or replace function app.role_grants(caps text[], cap text)
returns boolean
language sql
immutable
as $$
  select cap = any (caps)
      or (cap = 'expense.view_all' and caps && array['expense.approve', 'expense.proxy', 'settlement.execute']::text[])
      or (cap = 'expense.create' and caps && array['expense.approve', 'expense.proxy']::text[])
      or (cap = 'invoice.view_all' and caps && array['invoice.send', 'invoice.payment']::text[])
      or (cap = 'invoice.create' and caps && array['invoice.send']::text[])
      or (cap = 'email.view' and caps && array['invoice.send']::text[])
      or (cap = 'performance.view_all' and caps && array['performance.proxy', 'performance.submission']::text[])
      or (cap = 'performance.create' and caps && array['performance.proxy', 'performance.submission']::text[])
      -- 明細を作る・年末調整をする人は、全員分の明細と人ごとの給与設定を見られないと計算できない
      or (cap = 'payslip.view_all' and caps && array['payslip.manage', 'payroll.year_end']::text[])
      or (cap = 'payroll.profile' and caps && array['payslip.manage', 'payroll.year_end']::text[]);
$$;

-- -----------------------------------------------------------------------------
-- 2. 今ある役職を付け替える（同じことができるように。給与明細を持つ役職は給与の 4 つ、など）
--    分けた後の項目を 1 つも持たない役職だけを対象にする（2 回目は何もしない）
-- -----------------------------------------------------------------------------

-- 分ける前の項目を、同じことができる分けた後の項目へ置き換える（検証で確かめられるよう関数にしている）
create or replace function app.split_legacy_capabilities(caps text[])
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(distinct mapped order by mapped), '{}')
    from (
      select unnest(case c
               when 'performance.manage' then array['performance.proxy', 'performance.submission']
               when 'master.manage' then array['master.partners', 'master.expense', 'master.bank', 'master.performance']
               when 'payslip.manage' then array['payslip.manage', 'payslip.view_all', 'payroll.profile', 'payroll.year_end']
               when 'invoice.send' then array['invoice.send', 'invoice.payment', 'email.view']
               when 'expense.approve' then array['expense.approve', 'expense.proxy']
               else array[c]
             end) as mapped
        from unnest(caps) as c
      union
      -- 全員分を見られた役職は、月次集計・CSV も出せた
      select 'report.export'
       where caps && array[
               'expense.view_all', 'invoice.view_all', 'performance.view_all',
               'expense.approve', 'settlement.execute', 'invoice.send', 'performance.manage'
             ]::text[]
    ) as x
   where mapped = any (app.capabilities_for_roles());
$$;

revoke execute on function app.split_legacy_capabilities(text[]) from public;

do $$
declare
  role_row record;
  new_caps text[];
begin
  for role_row in
    select id, organization_id, capabilities
      from public.organization_roles
     where not (capabilities && array[
             'expense.proxy', 'invoice.payment', 'email.view', 'performance.proxy', 'performance.submission',
             'payslip.view_all', 'payroll.profile', 'payroll.year_end',
             'master.partners', 'master.expense', 'master.bank', 'master.performance', 'report.export'
           ]::text[])
  loop
    new_caps := app.split_legacy_capabilities(role_row.capabilities);
    if new_caps is distinct from (select coalesce(array_agg(distinct c order by c), '{}') from unnest(role_row.capabilities) as c) then
      update public.organization_roles set capabilities = new_caps where id = role_row.id;
      insert into public.audit_logs (organization_id, actor_user_id, action, target_type, target_id, before, after)
      values (
        role_row.organization_id, null, 'role.capabilities_migrated', 'organization_role', role_row.id::text,
        jsonb_build_object('capabilities', role_row.capabilities),
        jsonb_build_object('capabilities', new_caps, 'reason', 'できることを 28 項目に分けた（047）')
      );
    end if;
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. ストレージの追加ポリシー（源泉徴収票の PDF は年末調整の担当も置く。storage スキーマがある Supabase だけ）
-- -----------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage スキーマがないため、ストレージの追加ポリシーの置き換えをスキップします（Supabase 以外の環境）';
    return;
  end if;
  begin
    execute $sql$drop policy if exists documents_insert on storage.objects$sql$;
    execute $sql$
      create policy documents_insert on storage.objects
        for insert to authenticated
        with check (
          bucket_id = 'documents'
          and (
               (select app.has_capability(((storage.foldername(name))[1])::uuid, 'expense.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'invoice.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'received_invoice.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'performance.create'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'payslip.manage'))
            or (select app.has_capability(((storage.foldername(name))[1])::uuid, 'payroll.year_end'))
          )
        )
    $sql$;
    raise notice 'ok  ストレージの追加ポリシー（047）';
  exception when others then
    raise warning 'ストレージの追加ポリシーを置き換えられませんでした: %（管理画面の Storage から、上の条件で作り直してください）', sqlerrm;
  end;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. ポリシーの置き換え（分けた Capability へ）
-- -----------------------------------------------------------------------------

-- bank_accounts INSERT
alter policy bank_accounts_insert on public.bank_accounts
  with check (( SELECT app.has_capability(bank_accounts.organization_id, 'master.bank'::text) AS has_capability));

-- bank_accounts UPDATE
alter policy bank_accounts_update on public.bank_accounts
  using (( SELECT app.has_capability(bank_accounts.organization_id, 'master.bank'::text) AS has_capability))
  with check (( SELECT app.is_member(bank_accounts.organization_id) AS is_member));

-- departments INSERT
alter policy departments_insert on public.departments
  with check (( SELECT app.has_capability(departments.organization_id, 'master.expense'::text) AS has_capability));

-- departments UPDATE
alter policy departments_update on public.departments
  using (( SELECT app.has_capability(departments.organization_id, 'master.expense'::text) AS has_capability))
  with check (( SELECT app.is_member(departments.organization_id) AS is_member));

-- email_events SELECT
alter policy email_events_select on public.email_events
  using (( SELECT app.has_capability(email_events.organization_id, 'email.view'::text) AS has_capability));

-- email_messages SELECT
alter policy email_messages_select on public.email_messages
  using (( SELECT app.has_capability(email_messages.organization_id, 'email.view'::text) AS has_capability));

-- expense_categories INSERT
alter policy expense_categories_insert on public.expense_categories
  with check (( SELECT app.has_capability(expense_categories.organization_id, 'master.expense'::text) AS has_capability));

-- expense_categories UPDATE
alter policy expense_categories_update on public.expense_categories
  using (( SELECT app.has_capability(expense_categories.organization_id, 'master.expense'::text) AS has_capability))
  with check (( SELECT app.is_member(expense_categories.organization_id) AS is_member));

-- files INSERT
alter policy files_insert on public.files
  with check (( SELECT (( SELECT app.has_capability(files.organization_id, 'expense.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'invoice.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'received_invoice.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'performance.create'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'payslip.manage'::text) AS has_capability) OR ( SELECT app.has_capability(files.organization_id, 'payroll.year_end'::text) AS has_capability))));

-- invoice_payments INSERT
alter policy invoice_payments_insert on public.invoice_payments
  with check (( SELECT app.has_capability(invoice_payments.organization_id, 'invoice.payment'::text) AS has_capability));

-- invoice_payments UPDATE
alter policy invoice_payments_update on public.invoice_payments
  using (( SELECT app.has_capability(invoice_payments.organization_id, 'invoice.payment'::text) AS has_capability))
  with check (( SELECT app.is_member(invoice_payments.organization_id) AS is_member));

-- member_payroll_profiles INSERT
alter policy member_payroll_profiles_insert on public.member_payroll_profiles
  with check ((( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = member_payroll_profiles.member_id) AND (m.organization_id = member_payroll_profiles.organization_id))))));

-- member_payroll_profiles SELECT
alter policy member_payroll_profiles_select on public.member_payroll_profiles
  using (( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability));

-- member_payroll_profiles UPDATE
alter policy member_payroll_profiles_update on public.member_payroll_profiles
  using (( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability))
  with check ((( SELECT app.has_capability(member_payroll_profiles.organization_id, 'payroll.profile'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = member_payroll_profiles.member_id) AND (m.organization_id = member_payroll_profiles.organization_id))))));

-- partners INSERT
alter policy partners_insert on public.partners
  with check (( SELECT app.has_capability(partners.organization_id, 'master.partners'::text) AS has_capability));

-- partners UPDATE
alter policy partners_update on public.partners
  using (( SELECT app.has_capability(partners.organization_id, 'master.partners'::text) AS has_capability))
  with check (( SELECT app.is_member(partners.organization_id) AS is_member));

-- payment_terms INSERT
alter policy payment_terms_insert on public.payment_terms
  with check (( SELECT app.has_capability(payment_terms.organization_id, 'master.partners'::text) AS has_capability));

-- payment_terms UPDATE
alter policy payment_terms_update on public.payment_terms
  using (( SELECT app.has_capability(payment_terms.organization_id, 'master.partners'::text) AS has_capability))
  with check (( SELECT app.is_member(payment_terms.organization_id) AS is_member));

-- payslip_items SELECT
alter policy payslip_items_select on public.payslip_items
  using ((EXISTS ( SELECT 1
   FROM payslips p
  WHERE ((p.id = payslip_items.payslip_id) AND (( SELECT app.has_capability(p.organization_id, 'payslip.view_all'::text) AS has_capability) OR ((p.member_id = ( SELECT app.current_member_id(p.organization_id) AS current_member_id)) AND (p.sent_at IS NOT NULL)))))));

-- payslips SELECT
alter policy payslips_select on public.payslips
  using ((( SELECT app.has_capability(payslips.organization_id, 'payslip.view_all'::text) AS has_capability) OR ((member_id = ( SELECT app.current_member_id(payslips.organization_id) AS current_member_id)) AND (sent_at IS NOT NULL))));

-- performance_businesses INSERT
alter policy performance_businesses_insert on public.performance_businesses
  with check (( SELECT app.has_capability(performance_businesses.organization_id, 'master.performance'::text) AS has_capability));

-- performance_businesses UPDATE
alter policy performance_businesses_update on public.performance_businesses
  using (( SELECT app.has_capability(performance_businesses.organization_id, 'master.performance'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_businesses.organization_id) AS is_member));

-- performance_carriers INSERT
alter policy performance_carriers_insert on public.performance_carriers
  with check (( SELECT app.has_capability(performance_carriers.organization_id, 'master.performance'::text) AS has_capability));

-- performance_carriers UPDATE
alter policy performance_carriers_update on public.performance_carriers
  using (( SELECT app.has_capability(performance_carriers.organization_id, 'master.performance'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_carriers.organization_id) AS is_member));

-- performance_days UPDATE
alter policy performance_days_update on public.performance_days
  using ((( SELECT app.has_capability(performance_days.organization_id, 'performance.proxy'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(performance_days.organization_id) AS current_member_id))))
  with check (( SELECT app.is_member(performance_days.organization_id) AS is_member));

-- performance_site_weeks INSERT
alter policy performance_site_weeks_insert on public.performance_site_weeks
  with check ((( SELECT app.has_capability(performance_site_weeks.organization_id, 'master.performance'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM performance_sites s
  WHERE ((s.id = performance_site_weeks.site_id) AND (s.organization_id = performance_site_weeks.organization_id))))));

-- performance_site_weeks UPDATE
alter policy performance_site_weeks_update on public.performance_site_weeks
  using (( SELECT app.has_capability(performance_site_weeks.organization_id, 'master.performance'::text) AS has_capability))
  with check ((( SELECT app.is_member(performance_site_weeks.organization_id) AS is_member) AND (EXISTS ( SELECT 1
   FROM performance_sites s
  WHERE ((s.id = performance_site_weeks.site_id) AND (s.organization_id = performance_site_weeks.organization_id))))));

-- performance_sites INSERT
alter policy performance_sites_insert on public.performance_sites
  with check (( SELECT app.has_capability(performance_sites.organization_id, 'master.performance'::text) AS has_capability));

-- performance_sites UPDATE
alter policy performance_sites_update on public.performance_sites
  using (( SELECT app.has_capability(performance_sites.organization_id, 'master.performance'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_sites.organization_id) AS is_member));

-- performance_submission_exceptions INSERT
alter policy performance_submission_exceptions_insert on public.performance_submission_exceptions
  with check ((( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.submission'::text) AS has_capability) OR (( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.create'::text) AS has_capability) AND (member_id = ( SELECT app.current_member_id(performance_submission_exceptions.organization_id) AS current_member_id)))));

-- performance_submission_exceptions UPDATE
alter policy performance_submission_exceptions_update on public.performance_submission_exceptions
  using ((( SELECT app.has_capability(performance_submission_exceptions.organization_id, 'performance.submission'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(performance_submission_exceptions.organization_id) AS current_member_id))))
  with check (( SELECT app.is_member(performance_submission_exceptions.organization_id) AS is_member));

-- performance_submission_settings INSERT
alter policy performance_submission_settings_insert on public.performance_submission_settings
  with check (( SELECT app.has_capability(performance_submission_settings.organization_id, 'performance.submission'::text) AS has_capability));

-- performance_submission_settings UPDATE
alter policy performance_submission_settings_update on public.performance_submission_settings
  using (( SELECT app.has_capability(performance_submission_settings.organization_id, 'performance.submission'::text) AS has_capability))
  with check (( SELECT app.is_member(performance_submission_settings.organization_id) AS is_member));

-- withholding_slip_deliveries INSERT
alter policy withholding_slip_deliveries_insert on public.withholding_slip_deliveries
  with check ((( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = withholding_slip_deliveries.member_id) AND (m.organization_id = withholding_slip_deliveries.organization_id))))));

-- withholding_slip_deliveries SELECT
alter policy withholding_slip_deliveries_select on public.withholding_slip_deliveries
  using ((( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(withholding_slip_deliveries.organization_id) AS current_member_id))));

-- withholding_slip_deliveries UPDATE
alter policy withholding_slip_deliveries_update on public.withholding_slip_deliveries
  using (( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability))
  with check (( SELECT app.has_capability(withholding_slip_deliveries.organization_id, 'payroll.year_end'::text) AS has_capability));

-- year_end_adjustments INSERT
alter policy year_end_adjustments_insert on public.year_end_adjustments
  with check ((( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = year_end_adjustments.member_id) AND (m.organization_id = year_end_adjustments.organization_id))))));

-- year_end_adjustments SELECT
alter policy year_end_adjustments_select on public.year_end_adjustments
  using (( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability));

-- year_end_adjustments UPDATE
alter policy year_end_adjustments_update on public.year_end_adjustments
  using (( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability))
  with check ((( SELECT app.has_capability(year_end_adjustments.organization_id, 'payroll.year_end'::text) AS has_capability) AND (EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.id = year_end_adjustments.member_id) AND (m.organization_id = year_end_adjustments.organization_id))))));

-- year_end_submissions SELECT
alter policy year_end_submissions_select on public.year_end_submissions
  using ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))));

-- year_end_submissions UPDATE
alter policy year_end_submissions_update on public.year_end_submissions
  using ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))))
  with check ((( SELECT app.has_capability(year_end_submissions.organization_id, 'payroll.year_end'::text) AS has_capability) OR (member_id = ( SELECT app.current_member_id(year_end_submissions.organization_id) AS current_member_id))));

-- -----------------------------------------------------------------------------
-- 5. 関数の置き換え（本文はすべての migration を流した状態の定義そのまま。判定の Capability だけを置き換えている）
-- -----------------------------------------------------------------------------

-- delete_bank_account
CREATE OR REPLACE FUNCTION app.delete_bank_account(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  acc        public.bank_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  remaining  integer;
begin
  select * into acc from public.bank_accounts where id = target_id for update;
  if not found or acc.deleted_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(acc.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(acc.organization_id, 'master.bank') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 最後の 1 つは消させない。振込先が無いと請求書を出せなくなる。
  select count(*) into remaining
    from public.bank_accounts
   where organization_id = acc.organization_id
     and deleted_at is null
     and id <> target_id;

  if remaining = 0 then
    return jsonb_build_object('ok', false, 'reason', 'last_account');
  end if;

  update public.bank_accounts
     set deleted_at = now(),
         is_default = false,
         updated_by = auth.uid()
   where id = target_id;

  -- 既定を消した場合は、残りのうち並び順が先頭のものを既定にする。
  -- 既定が無い状態にすると、請求書の作成画面で何も選ばれていない状態になる。
  if acc.is_default then
    update public.bank_accounts
       set is_default = true
     where id = (
       select id from public.bank_accounts
        where organization_id = acc.organization_id and deleted_at is null
        order by sort_order, created_at
        limit 1
     );
  end if;

  return jsonb_build_object('ok', true, 'was_default', acc.is_default);
end;
$function$;

-- delete_performance_day
CREATE OR REPLACE FUNCTION app.delete_performance_day(target_day_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  day        public.performance_days%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
begin
  select * into day from public.performance_days
   where id = target_day_id and deleted_at is null
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'day_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(day.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;

  is_admin := app.has_capability(day.organization_id, 'performance.proxy');

  -- 本人が消せるのは当日の自分の分だけ。それ以外は管理者。
  if not is_admin then
    if day.member_id <> actor_id then
      return jsonb_build_object('ok', false, 'reason', 'not_own_record');
    end if;
    if day.work_date <> app.today_jst() then
      return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
    end if;
  end if;

  -- 明細は親とともに残す（行は消さず、一覧から外れる）。
  -- 再登録できるよう、部分一意インデックスは deleted_at is null を条件にしている。
  update public.performance_days
     set deleted_at = now(),
         updated_by = auth.uid()
   where id = day.id;

  return jsonb_build_object('ok', true, 'performance_day_id', day.id);
end;
$function$;

-- delete_performance_master
CREATE OR REPLACE FUNCTION app.delete_performance_master(target_kind text, target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  org        uuid;
  removed    integer := 0;
  sites_gone integer := 0;
  remaining  integer;
begin
  if target_kind = 'site' then
    select organization_id into org from public.performance_sites
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'carrier' then
    select organization_id into org from public.performance_carriers
     where id = target_id and deleted_at is null
     for update;
  elsif target_kind = 'business' then
    select organization_id into org from public.performance_businesses
     where id = target_id and deleted_at is null
     for update;
  else
    return jsonb_build_object('ok', false, 'reason', 'invalid_kind');
  end if;

  if org is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not app.has_capability(org, 'master.performance') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;

  if target_kind = 'site' then
    delete from public.performance_entries
     where organization_id = org and site_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
    sites_gone := 1;
  elsif target_kind = 'carrier' then
    delete from public.performance_entries
     where organization_id = org and carrier_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where carrier_id = target_id and organization_id = org and deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  else
    -- 最後の 1 つは消さない（実績の画面が使えなくなるため）
    select count(*) into remaining from public.performance_businesses
     where organization_id = org and deleted_at is null and id <> target_id;
    if remaining = 0 then
      return jsonb_build_object('ok', false, 'reason', 'last_business');
    end if;

    delete from public.performance_entries e
     using public.performance_carriers c
     where e.organization_id = org and e.carrier_id = c.id and c.business_id = target_id;
    get diagnostics removed = row_count;

    update public.performance_sites s
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
      from public.performance_carriers c
     where s.organization_id = org and s.carrier_id = c.id and c.business_id = target_id
       and s.deleted_at is null;
    get diagnostics sites_gone = row_count;

    update public.performance_carriers
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where organization_id = org and business_id = target_id and deleted_at is null;

    update public.performance_businesses
       set deleted_at = now(), is_active = false, updated_by = auth.uid()
     where id = target_id and organization_id = org;
  end if;

  return jsonb_build_object('ok', true, 'deleted_entries', removed, 'deleted_sites', sites_gone);
end;
$function$;

-- record_invoice_payment
CREATE OR REPLACE FUNCTION app.record_invoice_payment(target_invoice uuid, target_paid_on date, target_amount bigint, target_method text DEFAULT NULL::text, target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  inv         public.invoices%rowtype;
  actor_id    uuid;
  actor_role  app.member_role;
  paid_total  bigint;
  remaining   bigint;
  payment_id  uuid;
begin
  select * into inv from public.invoices where id = target_invoice;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(inv.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(inv.organization_id, 'invoice.payment') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if inv.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_sent',
                              'current_status', inv.status::text);
  end if;

  if target_paid_on is null then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_required');
  end if;
  if target_paid_on > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'paid_on_in_future');
  end if;

  if target_amount is null or target_amount <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  end if;

  select coalesce(sum(amount), 0)::bigint into paid_total
    from public.invoice_payments
   where invoice_id = inv.id and voided_at is null;

  remaining := inv.total - paid_total;
  if target_amount > remaining then
    return jsonb_build_object('ok', false, 'reason', 'amount_exceeds_outstanding',
                              'remaining', remaining);
  end if;

  insert into public.invoice_payments
    (organization_id, invoice_id, paid_on, amount, method, note, created_by, updated_by)
  values
    (inv.organization_id, inv.id, target_paid_on, target_amount,
     nullif(btrim(coalesce(target_method, '')), ''),
     nullif(btrim(coalesce(target_note, '')), ''),
     auth.uid(), auth.uid())
  returning id into payment_id;

  return jsonb_build_object(
    'ok', true,
    'payment_id', payment_id,
    'remaining', remaining - target_amount
  );
end;
$function$;

-- save_performance_day
CREATE OR REPLACE FUNCTION app.save_performance_day(target_day_id uuid, target_member_id uuid, target_work_date date, target_worked boolean, target_note text, target_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m          public.organization_members%rowtype;
  day        public.performance_days%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  is_admin   boolean;
  is_self    boolean;
  days_ago   integer;
  entry      jsonb;
  idx        integer := 0;
  v_carrier  public.performance_carriers%rowtype;
  v_site     public.performance_sites%rowtype;
  v_client   public.partners%rowtype;
  n_mnp integer; n_new integer; n_up integer;
  n_card integer; n_denki integer; n_hikari integer;
  n_extra1 integer; n_extra2 integer; n_extra3 integer; n_extra4 integer;
  created    boolean;
  use_client boolean;
  v_client_id uuid;
begin
  -- ── 対象のメンバーと組織 ──────────────────────────────────
  select * into m from public.organization_members
   where id = target_member_id and deleted_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'member_not_found');
  end if;
  org := m.organization_id;

  -- 会社設定: 実績にクライアント（発注元）を記録するか（既定は記録しない）
  use_client := coalesce((select (value #>> '{}')::boolean from public.organization_settings
                           where organization_id = org and key = 'performance_client_enabled'), false);

  select member_id, member_role into actor_id, actor_role from app.current_member(org);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  is_admin := app.has_capability(org, 'performance.proxy');
  is_self  := (actor_id = target_member_id);

  -- 他人の実績を登録・修正できるのは管理者のみ
  if not is_admin and not is_self then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- ── 日付 ────────────────────────────────────────────────
  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;
  if target_work_date > app.today_jst() then
    return jsonb_build_object('ok', false, 'reason', 'future_date');
  end if;
  days_ago := app.today_jst() - target_work_date;

  if target_worked is null then
    return jsonb_build_object('ok', false, 'reason', 'worked_required');
  end if;

  -- ── 対象の行（編集か新規か） ───────────────────────────────
  if target_day_id is not null then
    select * into day from public.performance_days
     where id = target_day_id and deleted_at is null
     for update;
    if not found or day.organization_id <> org then
      return jsonb_build_object('ok', false, 'reason', 'day_not_found');
    end if;
    -- 本人・日付は動かせない（別の日にしたいなら新しく作る）
    if day.member_id <> target_member_id or day.work_date <> target_work_date then
      return jsonb_build_object('ok', false, 'reason', 'identity_change_not_allowed');
    end if;
  else
    -- 同じ人・同じ日が既にあるなら、新規ではなくそれを編集する
    select * into day from public.performance_days
     where organization_id = org
       and member_id = target_member_id
       and work_date = target_work_date
       and deleted_at is null
     for update;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'duplicate_day', 'performance_day_id', day.id
      );
    end if;
  end if;

  created := day.id is null;

  -- ── 編集できる期間 ───────────────────────────────────────
  if not is_admin then
    if created then
      -- 新規登録: 3 日以内なら本人が出せる
      if days_ago > app.performance_submit_window_days() then
        return jsonb_build_object('ok', false, 'reason', 'submit_window_closed');
      end if;
    else
      -- 編集: 当日のみ本人が直せる
      if days_ago > 0 then
        return jsonb_build_object('ok', false, 'reason', 'edit_window_closed');
      end if;
    end if;
  end if;

  -- ── 明細の形 ────────────────────────────────────────────
  if target_entries is null or jsonb_typeof(target_entries) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'entries_invalid');
  end if;

  if target_worked = false and jsonb_array_length(target_entries) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'entries_without_work');
  end if;

  if jsonb_array_length(target_entries) > 50 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_entries');
  end if;

  -- 先に全件を検査する（途中で失敗して一部だけ保存されるのを避ける）
  for entry in select * from jsonb_array_elements(target_entries) loop
    idx := idx + 1;

    select * into v_carrier from public.performance_carriers
     where id = (entry ->> 'carrier_id')::uuid and organization_id = org;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'carrier_not_found', 'index', idx);
    end if;

    select * into v_site from public.performance_sites
     where id = (entry ->> 'site_id')::uuid
       and organization_id = org
       and deleted_at is null;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'site_not_found', 'index', idx);
    end if;

    -- 複合外部キーでも弾かれるが、利用者に直せる理由を返すためここで見る
    if v_site.carrier_id <> v_carrier.id then
      return jsonb_build_object('ok', false, 'reason', 'site_carrier_mismatch', 'index', idx);
    end if;

    -- クライアントは会社設定で使う会社だけ必須（028）。使わない会社では受け取っても保存しない
    if use_client then
      if nullif(entry ->> 'client_id', '') is null then
        return jsonb_build_object('ok', false, 'reason', 'client_required', 'index', idx);
      end if;
      select * into v_client from public.partners
       where id = (entry ->> 'client_id')::uuid
         and organization_id = org
         and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'client_not_found', 'index', idx);
      end if;
    end if;

    begin
      n_mnp    := coalesce((entry ->> 'mnp')::integer, 0);
      n_new    := coalesce((entry ->> 'new')::integer, 0);
      n_up     := coalesce((entry ->> 'up')::integer, 0);
      n_card   := coalesce((entry ->> 'card')::integer, 0);
      n_denki  := coalesce((entry ->> 'denki')::integer, 0);
      n_hikari := coalesce((entry ->> 'hikari')::integer, 0);
      n_extra1 := coalesce((entry ->> 'extra1')::integer, 0);
      n_extra2 := coalesce((entry ->> 'extra2')::integer, 0);
      n_extra3 := coalesce((entry ->> 'extra3')::integer, 0);
      n_extra4 := coalesce((entry ->> 'extra4')::integer, 0);
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'count_invalid', 'index', idx);
    end;

    if n_mnp    not between 0 and 999 or n_new   not between 0 and 999
    or n_up     not between 0 and 999 or n_card  not between 0 and 999
    or n_denki  not between 0 and 999 or n_hikari not between 0 and 999
    or n_extra1 not between 0 and 999 or n_extra2 not between 0 and 999 or n_extra3 not between 0 and 999 or n_extra4 not between 0 and 999 then
      return jsonb_build_object('ok', false, 'reason', 'count_out_of_range', 'index', idx);
    end if;

    -- そのキャリアで扱わない項目に件数が入っているのは入力ミス
    if (not v_carrier.uses_mnp    and n_mnp    > 0)
    or (not v_carrier.uses_new    and n_new    > 0)
    or (not v_carrier.uses_up     and n_up     > 0)
    or (not v_carrier.uses_card   and n_card   > 0)
    or (not v_carrier.uses_denki  and n_denki  > 0)
    or (not v_carrier.uses_hikari and n_hikari > 0)
    or (not v_carrier.uses_extra1 and n_extra1 > 0)
    or (not v_carrier.uses_extra2 and n_extra2 > 0)
    or (not v_carrier.uses_extra3 and n_extra3 > 0)
    or (not v_carrier.uses_extra4 and n_extra4 > 0) then
      return jsonb_build_object('ok', false, 'reason', 'item_not_used_by_carrier', 'index', idx);
    end if;
  end loop;

  -- ── 稼働日を作る / 直す ──────────────────────────────────
  if created then
    insert into public.performance_days
      (organization_id, member_id, work_date, worked, note, created_by, updated_by)
    values
      (org, target_member_id, target_work_date, target_worked,
       nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
    returning * into day;
  else
    -- 明細を先に消すのは、worked を false に落とすときにトリガへ掛からないため
    delete from public.performance_entries where performance_day_id = day.id;

    update public.performance_days
       set worked     = target_worked,
           note       = nullif(btrim(coalesce(target_note, '')), ''),
           updated_by = auth.uid()
     where id = day.id
    returning * into day;
  end if;

  -- ── 明細を入れ直す ───────────────────────────────────────
  for entry in select * from jsonb_array_elements(target_entries) loop
    insert into public.performance_entries (
      organization_id, performance_day_id, carrier_id, site_id, client_id,
      mnp_count, new_count, up_count, card_count, denki_count, hikari_count,
      extra1_count, extra2_count, extra3_count, extra4_count,
      created_by, updated_by
    ) values (
      org, day.id,
      (entry ->> 'carrier_id')::uuid,
      (entry ->> 'site_id')::uuid,
      case when use_client then nullif(entry ->> 'client_id', '')::uuid end,
      coalesce((entry ->> 'mnp')::integer, 0),
      coalesce((entry ->> 'new')::integer, 0),
      coalesce((entry ->> 'up')::integer, 0),
      coalesce((entry ->> 'card')::integer, 0),
      coalesce((entry ->> 'denki')::integer, 0),
      coalesce((entry ->> 'hikari')::integer, 0),
      coalesce((entry ->> 'extra1')::integer, 0),
      coalesce((entry ->> 'extra2')::integer, 0),
      coalesce((entry ->> 'extra3')::integer, 0),
      coalesce((entry ->> 'extra4')::integer, 0),
      auth.uid(), auth.uid()
    );
  end loop;

  return jsonb_build_object(
    'ok', true,
    'performance_day_id', day.id,
    'created', created,
    'entry_count', jsonb_array_length(target_entries)
  );
end;
$function$;

-- save_transport_expenses
CREATE OR REPLACE FUNCTION app.save_transport_expenses(target_member_id uuid, target_rows jsonb, target_submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m            public.organization_members%rowtype;
  org          uuid;
  actor_id     uuid;
  actor_role   app.member_role;
  is_admin     boolean;
  category     public.expense_categories%rowtype;
  category_code text;
  row_         jsonb;
  used_on_     date;
  amount_      bigint;
  site_id_     uuid;
  site         public.performance_sites%rowtype;
  destination_ text;
  route_       text;
  round_trip_  boolean;
  note_        text;
  has_note     boolean;
  existing     public.expenses%rowtype;
  new_status   app.expense_status;
  saved        integer := 0;
  cleared      integer := 0;
  skipped      integer := 0;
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
  if not app.has_capability(org, 'expense.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  is_admin := app.has_capability(org, 'expense.proxy');

  -- 他人の立替を入れられるのは管理者だけ
  if actor_id <> target_member_id and not is_admin then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  -- 交通費に使う勘定科目は会社設定で決める（会社ごとに科目の作りが違うため）
  select coalesce(value #>> '{}', 'travel') into category_code
    from public.organization_settings
   where organization_id = org and key = 'transport_category_code';
  category_code := coalesce(category_code, 'travel');

  select * into category from public.expense_categories
   where organization_id = org and code = category_code and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'transport_category_missing',
                              'code', category_code);
  end if;

  new_status := case when target_submit then 'submitted' else 'draft' end;

  -- 備考の長さは、1 行も書く前にまとめて確かめる（途中の行まで保存されて止まることが無いように。044）
  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    note_ := nullif(btrim(coalesce(row_ ->> 'note', '')), '');
    if note_ is not null and char_length(note_) > 200 then
      return jsonb_build_object('ok', false, 'reason', 'note_too_long', 'used_on', row_ ->> 'used_on');
    end if;
  end loop;

  for row_ in select * from jsonb_array_elements(coalesce(target_rows, '[]'::jsonb)) loop
    used_on_ := (row_ ->> 'used_on')::date;
    if used_on_ is null then
      return jsonb_build_object('ok', false, 'reason', 'date_required');
    end if;

    amount_      := coalesce((row_ ->> 'amount')::bigint, 0);
    site_id_     := nullif(row_ ->> 'site_id', '')::uuid;
    route_       := nullif(btrim(coalesce(row_ ->> 'route', '')), '');
    destination_ := nullif(btrim(coalesce(row_ ->> 'destination', '')), '');
    round_trip_  := coalesce((row_ ->> 'round_trip')::boolean, false);
    -- 備考（いつもと違う日の事情。044）。キーが無いとき（実績の登録から保存するとき）は、入っている備考を変えない
    has_note     := row_ ? 'note';
    note_        := nullif(btrim(coalesce(row_ ->> 'note', '')), '');

    -- 現場を選んだときは、その時点の名前を焼き付ける。
    -- マスタを改名しても、過去の交通費の根拠は変わらないようにするため。
    if site_id_ is not null then
      select * into site from public.performance_sites
       where id = site_id_ and organization_id = org and deleted_at is null;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'site_not_found');
      end if;
      destination_ := coalesce(destination_, site.name);
    end if;

    select * into existing from public.expenses
     where organization_id = org
       and payer_member_id = target_member_id
       and used_on = used_on_
       and is_transport
       and deleted_at is null
     order by created_at
     limit 1
     for update;

    if found then
      -- 申請より先に進んだ行には触れない
      if existing.status not in ('draft', 'returned') then
        skipped := skipped + 1;
        continue;
      end if;

      if amount_ <= 0 then
        update public.expenses
           set deleted_at = now(), updated_by = auth.uid()
         where id = existing.id;
        cleared := cleared + 1;
        continue;
      end if;

      update public.expenses
         set amount                = amount_,
             category_id           = category.id,
             transport_site_id     = site_id_,
             transport_destination = destination_,
             transport_route       = route_,
             transport_round_trip  = round_trip_,
             note                  = case when has_note then note_ else existing.note end,
             description           = coalesce(destination_, route_, '交通費'),
             status                = new_status,
             submitted_at          = case when target_submit then now() else existing.submitted_at end,
             updated_by            = auth.uid()
       where id = existing.id;
      saved := saved + 1;
      continue;
    end if;

    -- 金額が無い日は、そもそも作らない
    if amount_ <= 0 then
      continue;
    end if;

    insert into public.expenses (
      organization_id, payer_member_id, used_on, category_id, amount,
      tax_rate_type, payment_method, description,
      has_receipt, is_transport,
      transport_site_id, transport_destination, transport_route, transport_round_trip, note,
      status, submitted_at, created_by, updated_by
    ) values (
      org, target_member_id, used_on_, category.id, amount_,
      -- 公共交通機関の運賃は 10% の課税取引。領収書は出ないのが普通
      'rate_10', 'personal_advance', coalesce(destination_, route_, '交通費'),
      false, true,
      site_id_, destination_, route_, round_trip_, note_,
      new_status, case when target_submit then now() else null end,
      auth.uid(), auth.uid()
    );
    saved := saved + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'saved', saved,
    'cleared', cleared,
    'skipped', skipped,
    'submitted', target_submit
  );
end;
$function$;

-- set_default_bank_account
CREATE OR REPLACE FUNCTION app.set_default_bank_account(target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  acc        public.bank_accounts%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
begin
  select * into acc from public.bank_accounts where id = target_id for update;
  if not found or acc.deleted_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(acc.organization_id);
  if actor_id is null or not app.has_capability(acc.organization_id, 'master.bank') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 先に全部を false にしてから 1 つだけ true にする。
  -- 逆順にすると部分一意インデックスに引っかかる。
  update public.bank_accounts
     set is_default = false, updated_by = auth.uid()
   where organization_id = acc.organization_id and is_default and deleted_at is null;

  update public.bank_accounts
     set is_default = true, updated_by = auth.uid()
   where id = target_id;

  return jsonb_build_object('ok', true);
end;
$function$;

-- set_submission_exception
CREATE OR REPLACE FUNCTION app.set_submission_exception(target_member_id uuid, target_work_date date, target_is_required boolean, target_note text, target_clear boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  -- 他人の予定を触れるのは管理者だけ
  if actor_id <> target_member_id
     and not app.has_capability(org, 'performance.submission') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_work_date is null then
    return jsonb_build_object('ok', false, 'reason', 'date_required');
  end if;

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
$function$;

-- set_submission_schedule
CREATE OR REPLACE FUNCTION app.set_submission_schedule(target_member_id uuid, target_year integer, target_month integer, target_dates date[], target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m             public.organization_members%rowtype;
  org           uuid;
  actor_id      uuid;
  actor_role    app.member_role;
  month_start   date;
  month_end     date;
  setting       public.performance_submission_settings%rowtype;
  weekday_names text[] := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  chosen        date[];
  day_          date;
  wants         boolean;
  weekday_due   boolean;
  clean_note    text;
  required_days integer := 0;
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
  if not app.has_capability(org, 'performance.create') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;
  if actor_id <> target_member_id
     and not app.has_capability(org, 'performance.submission') then
    return jsonb_build_object('ok', false, 'reason', 'not_own_record');
  end if;

  if target_year is null or target_month is null
     or target_month < 1 or target_month > 12
     or target_year < 2000 or target_year > 2999 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_month');
  end if;

  month_start := make_date(target_year, target_month, 1);
  month_end   := (month_start + interval '1 month' - interval '1 day')::date;

  -- その月の日付だけを残し、重複を除く
  select coalesce(array_agg(distinct d), '{}'::date[]) into chosen
    from unnest(coalesce(target_dates, '{}'::date[])) as d
   where d between month_start and month_end;

  select * into setting from public.performance_submission_settings
   where organization_id = org and member_id = target_member_id;

  clean_note := nullif(btrim(coalesce(target_note, '')), '');

  for day_ in select generate_series(month_start, month_end, interval '1 day')::date loop
    wants := day_ = any (chosen);

    -- 曜日の設定でもともと対象になる日か
    weekday_due := setting.id is not null
                   and setting.is_required
                   and not coalesce(setting.uses_schedule, false)
                   and weekday_names[extract(isodow from day_)::integer] = any (setting.weekdays);

    if wants then
      required_days := required_days + 1;

      update public.performance_submission_exceptions
         set is_required = true,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, true, clean_note, auth.uid(), auth.uid());
      end if;

    elsif weekday_due then
      -- 曜日では対象になる日だが、予定から外れた。明示的に「対象外」を残す
      update public.performance_submission_exceptions
         set is_required = false,
             note        = clean_note,
             deleted_at  = null,
             updated_by  = auth.uid()
       where organization_id = org and member_id = target_member_id and work_date = day_;

      if not found then
        insert into public.performance_submission_exceptions
          (organization_id, member_id, work_date, is_required, note, created_by, updated_by)
        values (org, target_member_id, day_, false, clean_note, auth.uid(), auth.uid());
      end if;

    else
      -- もともと対象でない日。行を残す意味がないので取り消す
      update public.performance_submission_exceptions
         set deleted_at = now(), updated_by = auth.uid()
       where organization_id = org and member_id = target_member_id
         and work_date = day_ and deleted_at is null;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'year', target_year,
    'month', target_month,
    'required_days', required_days
  );
end;
$function$;

-- set_submission_setting
CREATE OR REPLACE FUNCTION app.set_submission_setting(target_member_id uuid, target_is_required boolean, target_weekdays text[], target_note text, target_uses_schedule boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m          public.organization_members%rowtype;
  org        uuid;
  actor_id   uuid;
  actor_role app.member_role;
  clean_days text[];
  setting_id uuid;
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
  if not app.has_capability(org, 'performance.submission') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  -- 重複と順序を整える。入力の揺れで制約に掛からないようにする。
  select array_agg(d order by idx) into clean_days
    from (
      select distinct on (w) w as d,
             array_position(array['mon','tue','wed','thu','fri','sat','sun']::text[], w) as idx
        from unnest(coalesce(target_weekdays, '{}'::text[])) as w
       where w = any (array['mon','tue','wed','thu','fri','sat','sun']::text[])
    ) s;

  clean_days := coalesce(clean_days, '{}'::text[]);

  -- 出勤予定で決める人は曜日を見ないが、表の制約（曜日が 1 つ以上）があるため
  -- 既定の毎日を入れておく。画面でも「曜日は使わない」と出す。
  if target_uses_schedule and array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  -- 対象にするなら曜日が 1 つ以上必要。外すなら is_required を false にする。
  if target_is_required and array_length(clean_days, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'weekdays_required');
  end if;
  if array_length(clean_days, 1) is null then
    clean_days := array['mon','tue','wed','thu','fri','sat','sun']::text[];
  end if;

  insert into public.performance_submission_settings
    (organization_id, member_id, is_required, weekdays, uses_schedule, note, created_by, updated_by)
  values
    (org, target_member_id, coalesce(target_is_required, true), clean_days,
     coalesce(target_uses_schedule, false),
     nullif(btrim(coalesce(target_note, '')), ''), auth.uid(), auth.uid())
  on conflict (organization_id, member_id) do update
    set is_required   = excluded.is_required,
        weekdays      = excluded.weekdays,
        uses_schedule = excluded.uses_schedule,
        note          = excluded.note,
        updated_by    = auth.uid()
  returning id into setting_id;

  return jsonb_build_object('ok', true, 'setting_id', setting_id);
end;
$function$;

-- void_invoice_payment
CREATE OR REPLACE FUNCTION app.void_invoice_payment(target_payment uuid, target_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  pay        public.invoice_payments%rowtype;
  actor_id   uuid;
  actor_role app.member_role;
  reason     text;
begin
  select * into pay from public.invoice_payments where id = target_payment;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'payment_not_found');
  end if;

  select member_id, member_role into actor_id, actor_role
    from app.current_member(pay.organization_id);
  if actor_id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_a_member');
  end if;
  if not app.has_capability(pay.organization_id, 'invoice.payment') then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_role');
  end if;

  if pay.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'payment_already_voided');
  end if;

  reason := nullif(btrim(coalesce(target_reason, '')), '');
  if reason is null then
    return jsonb_build_object('ok', false, 'reason', 'void_reason_required');
  end if;

  update public.invoice_payments
     set voided_at   = now(),
         voided_by   = actor_id,
         void_reason = reason,
         updated_by  = auth.uid()
   where id = pay.id;

  return jsonb_build_object('ok', true, 'payment_id', pay.id);
end;
$function$;

