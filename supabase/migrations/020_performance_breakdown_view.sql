-- =============================================================================
-- 020. キャリア・クライアント・現場ごとの月次集計
--
-- 【なぜビューを足すか】
--   018 の月次集計は「社員 × 月」までしか返さない。
--   キャリア別の画面は「キャリア × 月」「キャリア × クライアント」
--   「キャリア × 現場」で数字を出す必要がある。
--   明細を全部アプリへ読み出して足し上げることもできるが、
--   6 か月ぶんとなると数千行をブラウザの裏で運ぶことになり、
--   月が変わるたびに重くなる。足し算は DB に任せる。
--
-- 【1 本のビューで足りる】
--   粒度を「月 × キャリア × 現場 × クライアント」まで細かくしておけば、
--   キャリア別・クライアント別・現場別のどれも、このビューを足し上げるだけで出せる。
--   画面ごとにビューを作ると、同じ数字の定義が 3 か所に散る。
--
-- 【割り算はしない】
--   018 と同じく、返すのは整数の件数だけ。生産性（割り算）はアプリ側で 1 回だけ行う。
--   SQL で割ると画面と CSV で丸めがずれる。
--
-- 【稼働人日は返さない】
--   稼働人日は「人 × 日」で数える。1 日に 2 キャリアで稼働した人を
--   キャリアごとに 1 人日と数えると、合計が実際の稼働日数より大きくなる。
--   キャリア別に意味のある分母が決められていないため、件数だけを返す。
--   （分母の定義が決まったら、ここに列を足す）
--
-- 【「稼働なし」の日は入らない】
--   明細が無い日は 1 行も作らない。件数の集計なので、それで足りる。
-- =============================================================================

create view public.v_performance_monthly_breakdown
with (security_invoker = true) as
select
  d.organization_id,
  extract(year  from d.work_date)::integer as year,
  extract(month from d.work_date)::integer as month,
  e.carrier_id,
  e.site_id,
  e.client_id,
  coalesce(sum(e.mnp_count),    0)::bigint as mnp_total,
  coalesce(sum(e.new_count),    0)::bigint as new_total,
  coalesce(sum(e.up_count),     0)::bigint as up_total,
  coalesce(sum(e.card_count),   0)::bigint as card_total,
  coalesce(sum(e.denki_count),  0)::bigint as denki_total,
  coalesce(sum(e.hikari_count), 0)::bigint as hikari_total,
  count(e.id)                              as entry_count,
  -- その組み合わせで稼働した「人 × 日」の数。
  -- キャリアをまたいで足すと重複するため、合計の分母には使わないこと。
  count(distinct (d.member_id, d.work_date)) as member_days
from public.performance_days d
join public.performance_entries e on e.performance_day_id = d.id
where d.deleted_at is null
  and d.worked
group by 1, 2, 3, 4, 5, 6;

comment on view public.v_performance_monthly_breakdown is
  'キャリア × 現場 × クライアントの月次集計。件数を整数で返すだけで、割り算はアプリ側で行う。member_days はキャリアをまたいで足すと重複するため合計の分母には使わない。';

grant select on public.v_performance_monthly_breakdown to authenticated;
