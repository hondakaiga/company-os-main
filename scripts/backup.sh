#!/usr/bin/env bash
# =============================================================================
# backup.sh — 業務データのバックアップを 1 ファイルに取り出す。
#
#   DATABASE_URL="postgres://..." bash scripts/backup.sh [出力先ディレクトリ]
#
# 【なぜデータだけを取るのか】
#   テーブル・関数・RLS は supabase/migrations に全文があり、
#   いつでも同じものを作り直せる（実際に本番環境を 1 から作り直して確認済み）。
#   作り直せないのは、人が入力した経費・請求書・領収書の記録だけ。
#   だからバックアップはデータに絞る。構造まで含めると、復元のときに
#   「どちらが正しい定義か」で迷うことになる。
#
# 【取らないもの】
#   - auth.users（ログイン情報）。Supabase が管理する領域で、
#     復元先では利用者が各自 Google で入り直せばよい。
#   - storage.objects（領収書の実体）。これは別にダウンロードする。
#     手順は docs/operations.md の 6 章を見ること。
#
# 【このファイルは秘密情報を含む】
#   取引先・金額・メールアドレスがそのまま入っている。
#   置き場所に注意し、不要になったら消すこと。
# =============================================================================
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL を設定してください（Supabase の Connection string）}"

OUT_DIR="${1:-backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="${OUT_DIR}/company-os-data-${STAMP}.dump"

mkdir -p "$OUT_DIR"

echo "== バックアップを取得します =="
echo "   出力先: ${OUT_FILE}"

# --data-only  : 構造は migrations が正本なので入れない
# --schema     : 業務データは public だけにある
# --format=c   : 圧縮され、復元時に順序を自動で解決できる形式
pg_dump \
  --data-only \
  --schema=public \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="$OUT_FILE" \
  "$DATABASE_URL"

SIZE="$(du -h "$OUT_FILE" | cut -f1)"

echo "== 完了 =="
echo "   ${OUT_FILE} (${SIZE})"
echo
echo "【必ず確認すること】"
echo "  1. ファイルサイズが 0 でないこと"
echo "  2. 直前のバックアップと比べて極端に小さくなっていないこと"
echo "     （小さくなっていたら、取得先を間違えている可能性があります）"
echo
echo "復元の手順は docs/operations.md の 6 章にあります。"
