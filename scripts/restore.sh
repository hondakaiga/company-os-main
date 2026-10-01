#!/usr/bin/env bash
# =============================================================================
# restore.sh — backup.sh で取ったデータを、作り直した環境へ戻す。
#
#   DATABASE_URL="postgres://..." bash scripts/restore.sh backups/company-os-data-xxx.dump
#
# 【前提】
#   復元先には、先に supabase/deploy/all-migrations.sql を適用しておくこと。
#   このスクリプトはデータだけを戻す。構造は作らない。
#
# 【空の環境にだけ流す】
#   すでに業務データが入っている環境に流すと、同じ行が二重に入るか、
#   主キーの衝突で途中まで入った状態になる。
#   そのため、業務テーブルが空でなければ最初に止める。
#
# 【トリガを一時的に止める理由】
#   監査ログ・精算・請求書には「追記のみ」「送信済みは変更不可」を守らせる
#   トリガが付いている。復元は過去の記録をそのまま書き戻す作業なので、
#   これらに引っかかる。session_replication_role = replica の間だけ
#   トリガと外部キーの検査を止め、終わったら必ず戻す。
#
#   この設定は「このセッションだけ」に効く。他の利用者には影響しない。
# =============================================================================
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL を設定してください（復元先の Connection string）}"

DUMP_FILE="${1:?復元するファイルを指定してください}"

if [ ! -f "$DUMP_FILE" ]; then
  echo "ファイルがありません: $DUMP_FILE" >&2
  exit 1
fi

echo "== 復元先を確認します =="

# 構造ができているか
TABLES="$(psql -t -A "$DATABASE_URL" -c \
  "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'")"

if [ "$TABLES" -lt 25 ]; then
  echo "テーブルが ${TABLES} 個しかありません。" >&2
  echo "先に supabase/deploy/all-migrations.sql を適用してください。" >&2
  exit 1
fi

# すでにデータが入っていないか
EXISTING="$(psql -t -A "$DATABASE_URL" -c "select count(*) from public.organizations")"

if [ "$EXISTING" != "0" ]; then
  echo "復元先にすでに ${EXISTING} 社の記録があります。" >&2
  echo "空の環境にだけ復元してください（二重に入ります）。" >&2
  exit 1
fi

echo "   テーブル ${TABLES} 個・業務データ 0 件。復元できます。"
echo
echo "== 復元します =="

# --disable-triggers は superuser を要求するため使わない。
# PGOPTIONS で接続時にセッション設定を渡すと、Supabase の postgres ロールでも効く。
# --single-transaction なので、途中で失敗すれば何も残らない。
PGOPTIONS="-c session_replication_role=replica" \
  pg_restore \
    --data-only \
    --no-owner \
    --no-privileges \
    --single-transaction \
    --dbname="$DATABASE_URL" \
    "$DUMP_FILE"

echo
echo "== 結果 =="
psql "$DATABASE_URL" -c "
select '会社' as 対象, count(*)::text as 件数 from public.organizations
union all select 'メンバー', count(*)::text from public.organization_members
union all select '経費',     count(*)::text from public.expenses
union all select '請求書',   count(*)::text from public.invoices
union all select '受領請求書', count(*)::text from public.received_invoices
union all select '精算',     count(*)::text from public.settlements
union all select '監査ログ', count(*)::text from public.audit_logs;"

echo
echo "【必ず確認すること】"
echo "  1. 上の件数が、障害前の件数と一致すること"
echo "  2. 画面にログインし、請求書を 1 件開いて金額が合っていること"
echo "  3. 領収書の画像が表示されること（Storage は別途復元が必要）"
