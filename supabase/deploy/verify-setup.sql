-- =============================================================================
-- verify-setup.sql
--   構築後の状態を確認する。Supabase の SQL Editor に貼って実行する。
--
-- 【なぜ別ファイルか】
--   Supabase の SQL Editor は RAISE NOTICE を画面に出さない。
--   結果が「表」として返るものだけが見える。
--   そのため確認は notice ではなく select で返す。
--
-- 何も壊しません。読むだけです。
-- =============================================================================

select
  row_number() over (order by sort) as "#",
  item   as "確認する項目",
  result as "結果",
  verdict as "判定"
from (

  -- 業務テーブルが揃っているか
  select 1 as sort,
    'テーブル' as item,
    count(*)::text || ' 個' as result,
    case when count(*) >= 25 then 'OK' else '不足' end as verdict
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'

  union all

  -- 組織ごとのデータ分離（RLS）
  select 2,
    'RLS ポリシー',
    count(*)::text || ' 個',
    case when count(*) >= 50 then 'OK' else '不足' end
  from pg_policies where schemaname = 'public'

  union all

  -- ここが 0 でないと他社のデータが見える
  select 3,
    'RLS が無いテーブル',
    coalesce(string_agg(c.relname, ', ' order by c.relname), 'なし'),
    case when count(*) = 0 then 'OK' else '危険' end
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and not c.relrowsecurity
    and exists (
      select 1 from information_schema.columns col
       where col.table_schema = 'public'
         and col.table_name = c.relname
         and col.column_name = 'organization_id'
    )

  union all

  -- 承認・精算などの処理本体
  select 4,
    '処理の関数（app）',
    count(*)::text || ' 個',
    case when count(*) >= 10 then 'OK' else '不足' end
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'app'

  union all

  -- 領収書の保存先。非公開であること。
  select 5,
    '領収書の保管場所',
    coalesce(
      (select case when public then '公開されている' else '非公開' end
         from storage.buckets where id = 'documents'),
      '未作成'),
    coalesce(
      (select case when public then '危険' else 'OK' end
         from storage.buckets where id = 'documents'),
      '要設定')

  union all

  -- 保管場所のアクセス制御（自組織のファイルだけ見える）
  select 6,
    '保管場所のアクセス制御',
    (select count(*)::text || ' 個'
       from pg_policies
      where schemaname = 'storage' and policyname like 'documents\_%'),
    case
      when (select count(*) from pg_policies
             where schemaname = 'storage' and policyname like 'documents\_%') = 2
      then 'OK' else '要設定'
    end

  union all

  -- 会社が登録されているか（この時点では 0 が正しい）
  select 7,
    '登録済みの会社',
    (select count(*)::text || ' 社' from public.organizations),
    '参考（構築の直後は 0 社）'

) as checks
order by sort;
