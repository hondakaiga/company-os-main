-- =============================================================================
-- enable-scheduled-sending.sql
--   請求書の「予約送信」を 5 分ごとに動かす。
--   実績の提出状況のお知らせ（LINE）を毎時動かす（会社ごとに選んだ時刻に送るため。2026-10-25）。
--
-- 【なぜ Supabase 側で動かすのか】
--   Vercel の無料プランの Cron は 1 日 1 回しか動かせない。
--   そのままだと「10:00 に予約」した請求書が翌日まで送られない。
--   Supabase の pg_cron（無料プランで使える）から 5 分ごとに Company OS を呼び出す。
--   Vercel 側にも 1 日 1 回の予備の実行があるので、これを設定し忘れても
--   予約が永久に送られないことはない（遅れるだけ）。
--
-- 【使い方】
--   1. 下の「ここだけ書き換える」の 2 行を編集する
--        app_url     … Company OS の URL（例: https://company-os-xxxx.vercel.app）。末尾の / は不要
--        cron_secret … Vercel の環境変数 CRON_SECRET と同じ値
--   2. Supabase の管理画面 → SQL Editor → New query に全文を貼り付けて Run
--   3. 最後に表示される表で、jobname が company-os-scheduled-invoices と company-os-performance-daily の
--      2 行があれば完了
--
-- 【安全性】
--   - 何度実行しても同じ結果になる（既存の設定は上書きする）
--   - CRON_SECRET は Supabase Vault（暗号化された保管庫）に入れ、SQL の履歴や
--     ジョブの定義には残らないようにしている
--   - 呼ばれた側（/api/cron/scheduled-invoices）は CRON_SECRET を確かめてから動く。
--     予約の取り出しは DB が「予約済み → 送信中」の条件付き更新で行うので、
--     Vercel 側の実行と重なっても二重送信にはならない
--
-- 【実績のお知らせ（毎時）】
--   Vercel の無料プランの Cron は 1 日 1 回（22 時台）なので、それだけだと 22 時以外の時刻を選んだ会社に送れない。
--   毎時 5 分に /api/cron/performance-daily を呼び、その時刻を選んだ会社にだけ送る。
--   同じ日に 2 回送らないことはアプリが確かめる（Vercel の 22 時台の実行と重なっても 1 回だけ）。
--
-- 【止めたいとき】
--   select cron.unschedule('company-os-scheduled-invoices');
--   select cron.unschedule('company-os-performance-daily');
-- =============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
declare
  -- ▼▼▼ ここだけ書き換える ▼▼▼
  app_url     text := 'https://ここに Company OS の URL';
  cron_secret text := 'ここに CRON_SECRET の値';
  -- ▲▲▲ ここだけ書き換える ▲▲▲

  existing uuid;
begin
  app_url := rtrim(trim(app_url), '/');
  cron_secret := trim(cron_secret);

  if app_url !~ '^https://[^ ]+$' then
    raise exception 'app_url を https:// から始まる Company OS の URL に書き換えてください（今の値: %）', app_url;
  end if;
  if cron_secret like 'ここに%' or length(cron_secret) < 16 then
    raise exception 'cron_secret を Vercel の環境変数 CRON_SECRET と同じ値に書き換えてください';
  end if;

  select id into existing from vault.secrets where name = 'company_os_app_url';
  if existing is null then
    perform vault.create_secret(app_url, 'company_os_app_url', 'Company OS の URL（予約送信の呼び出し先）');
  else
    perform vault.update_secret(existing, app_url);
  end if;

  existing := null;
  select id into existing from vault.secrets where name = 'company_os_cron_secret';
  if existing is null then
    perform vault.create_secret(cron_secret, 'company_os_cron_secret', 'Vercel の CRON_SECRET と同じ値');
  else
    perform vault.update_secret(existing, cron_secret);
  end if;

  if exists (select 1 from cron.job where jobname = 'company-os-scheduled-invoices') then
    perform cron.unschedule('company-os-scheduled-invoices');
  end if;

  perform cron.schedule(
    'company-os-scheduled-invoices',
    '*/5 * * * *',
    $job$
      select net.http_post(
        url     := (select decrypted_secret from vault.decrypted_secrets where name = 'company_os_app_url')
                   || '/api/cron/scheduled-invoices',
        headers := jsonb_build_object(
                     'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
                                                     where name = 'company_os_cron_secret'),
                     'Content-Type', 'application/json'),
        body    := '{}'::jsonb,
        timeout_milliseconds := 60000
      );
    $job$
  );

  if exists (select 1 from cron.job where jobname = 'company-os-performance-daily') then
    perform cron.unschedule('company-os-performance-daily');
  end if;

  perform cron.schedule(
    'company-os-performance-daily',
    '5 * * * *',
    $job$
      select net.http_get(
        url     := (select decrypted_secret from vault.decrypted_secrets where name = 'company_os_app_url')
                   || '/api/cron/performance-daily',
        headers := jsonb_build_object(
                     'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets
                                                     where name = 'company_os_cron_secret')),
        timeout_milliseconds := 60000
      );
    $job$
  );
end $$;

-- 設定の確認（秘密の値は表示しない）
select jobid, jobname, schedule, active
  from cron.job
 where jobname in ('company-os-scheduled-invoices', 'company-os-performance-daily');

-- 直近の呼び出し結果を見るとき（設定から 5 分以上たってから実行する）:
--   select id, status_code, created, left(content, 200) as content
--     from net._http_response order by created desc limit 5;
--   status_code が 200 なら正常、401 なら cron_secret が Vercel と違う。
