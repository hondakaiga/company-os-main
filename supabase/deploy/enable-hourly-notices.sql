-- =============================================================================
-- enable-hourly-notices.sql
--   実績の提出状況のお知らせ（LINE）を毎時動かす。2026-10-25 に足した。
--
-- 【誰が使うか】
--   2026-10-25 より前に構築した環境だけ。それ以降に構築した環境は enable-scheduled-sending.sql に
--   同じ設定が入っているので要らない（流しても同じ結果になるだけ）。
--
-- 【なぜ要るか】
--   Vercel の無料プランの Cron は 1 日 1 回（22 時台）しか動かないため、22 時以外を選んだ会社に送れない。
--   Supabase の pg_cron から毎時 5 分にアプリを呼び、その時刻を選んだ会社にだけ送る。
--   同じ日に 2 回送らないことはアプリが確かめる（Vercel の 22 時台の実行と重なっても 1 回だけ）。
--
-- 【書き換えるところは無い】
--   URL と CRON_SECRET は、構築のときに enable-scheduled-sending.sql で Supabase Vault に入れた値を使う。
--   入っていなければ、止めてその旨を表示する（そのときは enable-scheduled-sending.sql を先に流す）。
--
-- 何度実行しても同じ結果になる。止めたいとき: select cron.unschedule('company-os-performance-daily');
-- =============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'company_os_app_url')
     or not exists (select 1 from vault.decrypted_secrets where name = 'company_os_cron_secret') then
    raise exception 'URL と CRON_SECRET が Vault にありません。先に enable-scheduled-sending.sql を流してください';
  end if;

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

-- 設定の確認（秘密の値は表示しない）。company-os-performance-daily の行があれば完了
select jobid, jobname, schedule, active
  from cron.job
 where jobname in ('company-os-scheduled-invoices', 'company-os-performance-daily');
