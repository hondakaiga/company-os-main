#!/usr/bin/env bash
# =============================================================================
# 「2 社目を設定だけで追加できる」ことを、実際に 2 社立ち上げて検証する。
#
#   bash scripts/verify-second-company.sh
#
# 必要な環境変数:
#   DATABASE_URL   例: postgres://postgres:postgres@127.0.0.1:54322/companyos_test
#
# 【このスクリプトが完成条件そのもの】
#   コードを 1 行も変えずに、業種も設定も違う 2 社が立ち上がり、
#   それぞれ独立して動くことを確認する（要件 18-14）。
#
#   ※ このスクリプトは DB を初期化します。本番の DATABASE_URL では実行しないこと。
# =============================================================================
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL を設定してください}"

case "$DATABASE_URL" in
  *supabase.co*|*supabase.com*)
    echo "本番らしき DATABASE_URL が指定されています。中止します。" >&2
    exit 2
    ;;
esac

echo "== ハードコード検査 =="
npx tsx scripts/check-hardcoding.ts

echo ""
echo "== スキーマを作り直す =="
psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL" <<'SQL'
drop schema if exists app cascade;
drop schema if exists auth cascade;
drop schema if exists storage cascade;
drop schema if exists public cascade;
create schema public;
SQL

psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL" -f supabase/test-harness/000_supabase_stub.sql

for f in supabase/migrations/*.sql; do
  psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL" -f "$f"
done
echo "  migration 適用済み"

echo ""
echo "== 1 社目を作る（コード変更なし）=="
npx tsx scripts/seed-organization.ts \
  --slug alpha \
  --name "アルファ商事" \
  --owner-email owner@alpha.example.com

echo ""
echo "== 2 社目を作る（コード変更なし）=="
# 1 社目とは業種も名称も異なる会社。スクリプトも引数の形も同じ。
npx tsx scripts/seed-organization.ts \
  --slug beta \
  --name "ベータ工業" \
  --legal-name "ベータ工業株式会社" \
  --owner-email owner@beta.example.com

echo ""
echo "== 2 社目の検証 =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/030_assert_second_company.sql

echo ""
echo "== Phase 1 完成条件の検証 =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/040_assert_acceptance.sql

echo ""
echo "== 請求書（発行・受領）の検証 =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/050_assert_invoices.sql
