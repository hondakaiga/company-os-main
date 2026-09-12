-- =============================================================================
-- create-organization.sql
--   新しい会社（organization）を 1 社登録する。
--
-- 【使い方】
--   1. 下の「ここだけ書き換える」の 4 行を編集する
--   2. Supabase の管理画面 → SQL Editor → New query に全文を貼り付ける
--   3. Run を押す
--   4. 下の Results に、作られた内容の表が出る
--
-- 【これが「2 社目を設定だけで追加できる」の実体】
--   コードは 1 行も変わらない。このファイルの 4 行だけが会社ごとに変わる。
--   scripts/seed-organization.ts と同じ内容を、
--   Node や psql を入れずにブラウザだけで実行できるようにしたもの。
--
-- 【安全性】
--   全体が 1 つのトランザクション。途中で失敗すれば何も残らない。
--   同じ slug で二度実行すると、最初のチェックで止まり何も変更しない。
--
-- 【ここでは会社固有の設定を入れない】
--   会社名とオーナーのメールアドレスだけを入れる。
--   登録番号・振込先・端数処理・請求書番号の接頭辞などは、
--   オーナーがログインしたあと管理画面から設定する。
--   SQL に書くと、設定を変えるたびに SQL を書くことになってしまう。
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- ここだけ書き換える
-- -----------------------------------------------------------------------------

create temporary table new_org_input on commit drop as
select
  -- 会社の識別子。英小文字・数字・ハイフンのみ。2〜63 文字。
  -- 後から変えられないので、短く分かりやすいものにする。
  'alpha'                      as slug,

  -- 画面や請求書に出る会社名
  'アルファ商事'                as name,

  -- 登記上の正式名称。通称と同じなら null のままでよい。
  null::text                   as legal_name,

  -- 最初のオーナーのメールアドレス。
  -- **このアドレスの Google アカウントでログインできるようになる。**
  -- 実在するアドレスを入れること。
  'owner@example.com'          as owner_email;

-- -----------------------------------------------------------------------------
-- 以下は書き換えない
-- -----------------------------------------------------------------------------

do $$
declare
  input record;
begin
  select * into input from new_org_input;

  if input.slug !~ '^[a-z0-9][a-z0-9-]{1,62}$' then
    raise exception 'slug は英小文字・数字・ハイフンのみ、2〜63 文字です（指定: %）', input.slug;
  end if;

  if input.owner_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'owner_email の形式が不正です（指定: %）', input.owner_email;
  end if;

  if btrim(input.name) = '' then
    raise exception '会社名が空です';
  end if;

  if exists (select 1 from public.organizations where slug = input.slug) then
    raise exception
      'slug "%" の会社はすでに登録されています。何も変更していません。', input.slug;
  end if;
end
$$;

-- ── 組織 ──────────────────────────────────────────────────
insert into public.organizations (slug, name, legal_name)
select slug, name, legal_name from new_org_input;

-- ── 最初のオーナー（招待状態）────────────────────────────
--   user_id は null。本人が Google ログインした時点で
--   app.handle_new_auth_user() トリガが自動で紐付ける。
insert into public.organization_members
  (organization_id, invited_email, display_name, role)
select o.id, i.owner_email, i.owner_email, 'owner'
  from public.organizations o, new_org_input i
 where o.slug = i.slug;

-- ── 勘定科目 ──────────────────────────────────────────────
--   どの会社でも使う一般的な科目のみ。会社固有の科目は管理画面から追加する。
--   「わからない」は必須（判断に迷う入力者を止めないため・要件 5-3）。
insert into public.expense_categories
  (organization_id, code, name, is_unknown, sort_order)
select o.id, c.code, c.name, c.is_unknown, c.sort_order
  from public.organizations o, new_org_input i,
  (values
    ('travel',        '旅費交通費',   false,   0),
    ('entertainment', '接待交際費',   false,  10),
    ('meeting',       '会議費',       false,  20),
    ('supplies',      '消耗品費',     false,  30),
    ('communication', '通信費',       false,  40),
    ('books',         '新聞図書費',   false,  50),
    ('outsourcing',   '外注費',       false,  60),
    ('advertising',   '広告宣伝費',   false,  70),
    ('utilities',     '水道光熱費',   false,  80),
    ('dues',          '諸会費',       false,  90),
    ('misc',          '雑費',         false, 100),
    ('unknown',       'わからない',   true,  110)
  ) as c(code, name, is_unknown, sort_order)
 where o.slug = i.slug;

-- ── 支払サイト ────────────────────────────────────────────
insert into public.payment_terms (organization_id, code, label, rule, sort_order)
select o.id, t.code, t.label, t.rule::jsonb, t.sort_order
  from public.organizations o, new_org_input i,
  (values
    ('month_end_next_month', '月末締翌月末',   '{"type":"month_end","offset_months":1}',              0),
    ('month_end_2months',    '月末締翌々月末', '{"type":"month_end","offset_months":2}',             10),
    ('next_month_10',        '翌月10日',       '{"type":"day_of_month","offset_months":1,"day":10}', 20),
    ('next_month_20',        '翌月20日',       '{"type":"day_of_month","offset_months":1,"day":20}', 30),
    ('days_after_30',        '30日後',         '{"type":"days_after","days":30}',                    40)
  ) as t(code, label, rule, sort_order)
 where o.slug = i.slug;

-- ── 承認ワークフロー（Phase 1 は 1 段階）──────────────────
insert into public.workflows (organization_id, target_type, name)
select o.id, 'expense', '経費の標準承認'
  from public.organizations o, new_org_input i
 where o.slug = i.slug;

insert into public.workflow_steps
  (organization_id, workflow_id, step_no, name, required_role)
select o.id, w.id, 1, '管理者承認', 'admin'
  from public.organizations o
  join public.workflows w on w.organization_id = o.id and w.target_type = 'expense'
  join new_org_input i on i.slug = o.slug;

-- ── 外部連携（既定はすべて OFF）───────────────────────────
--   Google が無くても全機能が動くことを既定にする（要件 8-4）。
insert into public.integrations (organization_id, provider, is_enabled)
select o.id, p.provider, false
  from public.organizations o, new_org_input i,
  (values ('google_drive'), ('google_sheets'), ('slack')) as p(provider)
 where o.slug = i.slug;

-- ── 会社設定 ──────────────────────────────────────────────
--   請求書番号の接頭辞だけ、slug から仮の値を入れておく。
--   実際の値はオーナーが管理画面から設定する。
insert into public.organization_settings (organization_id, key, value)
select o.id, 'invoice_number_prefix', to_jsonb(upper(i.slug))
  from public.organizations o, new_org_input i
 where o.slug = i.slug;

commit;

-- =============================================================================
-- 確認（下の Results に表が出ます）
-- =============================================================================

select
  o.name        as "会社名",
  o.slug        as "識別子",
  m.invited_email as "オーナー（このアドレスでログインします）",
  (select count(*) from public.expense_categories c where c.organization_id = o.id)::text || ' 件' as "勘定科目",
  (select count(*) from public.payment_terms t where t.organization_id = o.id)::text || ' 件'      as "支払サイト",
  (select count(*) from public.workflows w where w.organization_id = o.id)::text || ' 件'          as "承認フロー",
  case when exists (
    select 1 from public.integrations g where g.organization_id = o.id and g.is_enabled
  ) then 'ON のものがあります' else 'すべて OFF（正常）' end as "外部連携"
from public.organizations o
join public.organization_members m
  on m.organization_id = o.id and m.role = 'owner'
order by o.created_at desc
limit 1;
