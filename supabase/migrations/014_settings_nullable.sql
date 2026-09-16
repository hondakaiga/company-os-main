-- =============================================================================
-- 014_settings_nullable.sql
--   organization_settings.value から not null を外す
--
-- 【なぜ必要か】
--   「未設定」を表す方法が無かった。
--
--   登録番号・振込先・送信元メールアドレスなどは、導入直後は空のまま運用が始まる。
--   会社設定の画面で空欄のまま保存すると、その項目は null として送られるが、
--   value 列が not null だったため**保存そのものが失敗していた**。
--
--     null value in column "value" of relation "organization_settings"
--     violates not-null constraint
--
--   1 項目でも空欄があると、その区画の設定が 1 つも保存できない。
--   新しい会社は必ず空欄から始まるため、**全顧客が最初の設定変更でこれに当たる**。
--
-- 【なぜ「行を消す」ではないのか】
--   DELETE はどのテーブルにも許可していない（002_organizations.sql 末尾）。
--   記録を消せないことを土台にしているため、設定だけ例外にはしない。
--   したがって「行はあるが値は null（＝未設定）」を正式に認める。
--
-- 【読み取り側は変更不要】
--   src/modules/organizations/settings.ts は .nullable().default(null) で受ける。
--   012_expense_approval.sql は coalesce((value #>> '{}')::boolean, false) で受ける。
--   どちらも null をそのまま「未設定」として扱う。
--
-- 【この誤りが自動検査をすり抜けた理由】
--   単体テストは Supabase クライアントを差し替えて動かしており、
--   DB の制約までは通らない。
--   DB 検証（test-harness）は SQL から直接 insert しており、
--   画面 → PostgREST → DB という実際の経路を通っていなかった。
--   再発防止として 040_assert_acceptance.sql に検査を追加した。
-- =============================================================================

alter table public.organization_settings
  alter column value drop not null;

comment on column public.organization_settings.value is
  '設定値（JSON）。null は「未設定」を意味する。key の一覧と型は '
  'src/modules/organizations/settings.ts が正本。';
