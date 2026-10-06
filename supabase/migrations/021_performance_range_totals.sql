-- =============================================================================
-- 021. 期間合計を DB 側で計算する
--
-- 【何が無駄だったか】
--   前月比は「1 日〜今日」のような月の途中までの合計を必要とする。
--   018 の月次ビューは月単位なので使えず、アプリ側では
--   「期間内の稼働日を全部読んで、明細も全部読んで、JS で足す」ことをしていた。
--
--   社員 10 人・1 人 20 日・1 日 2 明細の会社なら、1 か月で
--   稼働日 200 行 ＋ 明細 400 行。全体サマリーは当月と前月の 2 回ぶん読むので、
--   画面を 1 回開くたびに 1,200 行を JSON で運んでいた。
--   そこから作る数字は 10 個ほどしかない。
--
-- 【何を足すか】
--   期間を渡すと整数だけを返す関数。運ぶのは 1 行になる。
--   読む行は同じでも、PostgreSQL の中で足して終わるため、
--   ネットワークと JSON の解析が丸ごと消える。
--
-- 【security invoker にする理由】
--   呼んだ人の権限で動くので RLS がそのまま効く。
--   member が他人の実績を含む合計を取れてしまう、という抜け道を作らない。
--
-- 【割り算はしない】
--   018・020 と同じく返すのは整数だけ。生産性はアプリ側で 1 回だけ割る。
-- =============================================================================

create or replace function app.performance_range_totals(
  target_org uuid,
  range_from date,
  range_to date,
  target_member uuid default null
)
returns table (
  worked_days    bigint,
  submitted_days bigint,
  mnp_total      bigint,
  new_total      bigint,
  up_total       bigint,
  card_total     bigint,
  denki_total    bigint,
  hikari_total   bigint,
  entry_count    bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select
    count(distinct d.work_date) filter (where d.worked)       as worked_days,
    count(distinct d.work_date)                               as submitted_days,
    coalesce(sum(e.mnp_count),    0)::bigint                   as mnp_total,
    coalesce(sum(e.new_count),    0)::bigint                   as new_total,
    coalesce(sum(e.up_count),     0)::bigint                   as up_total,
    coalesce(sum(e.card_count),   0)::bigint                   as card_total,
    coalesce(sum(e.denki_count),  0)::bigint                   as denki_total,
    coalesce(sum(e.hikari_count), 0)::bigint                   as hikari_total,
    count(e.id)                                                as entry_count
  from public.performance_days d
  left join public.performance_entries e on e.performance_day_id = d.id
  where d.organization_id = target_org
    and d.deleted_at is null
    and d.work_date between range_from and range_to
    and (target_member is null or d.member_id = target_member);
$$;

comment on function app.performance_range_totals is
  '期間の合計を整数で返す（RLS は呼び出した人の権限で効く）。前月比のように月の途中で区切る集計に使う。割り算はアプリ側で行う。';

create or replace function public.performance_range_totals(
  target_org uuid, range_from date, range_to date, target_member uuid default null
)
returns table (
  worked_days bigint, submitted_days bigint,
  mnp_total bigint, new_total bigint, up_total bigint,
  card_total bigint, denki_total bigint, hikari_total bigint,
  entry_count bigint
)
language sql stable security invoker set search_path = public, pg_temp as $$
  select * from app.performance_range_totals(target_org, range_from, range_to, target_member);
$$;

revoke execute on function app.performance_range_totals(uuid, date, date, uuid) from public, anon;
revoke execute on function public.performance_range_totals(uuid, date, date, uuid) from public, anon;
grant execute on function app.performance_range_totals(uuid, date, date, uuid) to authenticated;
grant execute on function public.performance_range_totals(uuid, date, date, uuid) to authenticated;


-- =============================================================================
-- 【稼働日に日付の索引を足す】
--   期間で絞る問い合わせ（上の関数、カレンダー、日ごとの一覧）は
--   すべて organization_id ＋ work_date で範囲検索する。
--   018 の索引は (organization_id, member_id, work_date) の部分一意索引だけで、
--   member_id を指定しない検索では先頭列が効かない。
-- =============================================================================

create index if not exists performance_days_org_date_idx
  on public.performance_days (organization_id, work_date)
  where deleted_at is null;

comment on index public.performance_days_org_date_idx is
  '期間で絞る集計（前月比・カレンダー・提出状況）のための索引。';
