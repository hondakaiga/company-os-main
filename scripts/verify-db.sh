#!/usr/bin/env bash
# =============================================================================
# ローカル PostgreSQL に全 migration を適用し直し、RLS と不変性を検証する。
#
#   bash scripts/verify-db.sh
#
# 必要な環境変数:
#   DATABASE_URL   例: postgres://postgres:postgres@127.0.0.1:54322/companyos_test
# =============================================================================
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL を設定してください}"

echo "== Supabase 互換スタブ =="
psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL" -f supabase/test-harness/000_supabase_stub.sql

echo "== マイグレーション =="
for f in supabase/migrations/*.sql; do
  echo "  applying $(basename "$f")"
  psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL" -f "$f"
done

echo "== RLS の設定漏れ検出 =="
npm run --silent check:rls

echo "== 検証データ =="
psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL" -f supabase/test-harness/010_seed_two_orgs.sql

echo "== 組織分離と不変性 =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/020_assert_rls.sql
