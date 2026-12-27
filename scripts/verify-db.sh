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

echo "== 実績管理 =="
# 010 の検証データには owner / admin / member / viewer の 4 ロールが揃っているため、
# ロールごとの出し分けをここで確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/025_assert_performance.sql
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/026_assert_performance_master.sql
# 現場ごとの週の区切り（042）: admin だけが直せ、他社の現場には作れない
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/033_assert_site_weeks.sql

echo "== 給与計算の設定 =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/027_assert_payroll_profiles.sql

echo "== 年末調整・丙欄・書類に載せる欄（040） =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/031_assert_year_end.sql

echo "== 明細の行の種類・本人の年末調整の申告・源泉徴収票の交付・振込先（041） =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/032_assert_payroll_self_service.sql

echo "== 実績の事業 =="
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/028_assert_performance_business.sql

echo "== LINE 連携 =="
# 連携コードの取り違え・閲覧範囲・直接書き換えの禁止を確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/030_assert_line.sql

echo "== 役職（043・046）と鍵の形の検査 =="
# 鍵が無いと役職を作れない・役職のできることだけが許される・鍵を取り消すと member に戻ることを確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/034_assert_custom_roles.sql

echo "== メンバーのよみがな（044） =="
# よみがなを直せるのはオーナーだけ・50 文字まで・他社から直せないことを確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/035_assert_member_kana.sql

echo "== 標準のロール（045） =="
# 画面・API から管理者・閲覧のみを付けられないこと、今いる人の移し方（鍵のある会社は役職へ）を確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/036_assert_standard_roles.sql

echo "== できることを 28 項目に分けた（047） =="
# 分ける前の役職の置き換え・役職の無い人の既定・分けた項目を 1 つだけ持つ役職の可否を確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/037_assert_split_capabilities.sql

echo "== 請求書・取引先・添付ファイルを権限のある人だけに（048） =="
# メンバーには請求書・取引先・受け取った請求書が見えない／作る人は自分の分だけ／ファイルは紐づく行が見える人だけ
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/038_assert_invoice_visibility.sql

echo "== シフト表の取り込み（049） =="
# 渡した人の 1 か月ぶんだけ置き換わる／1 人でも不正なら書かない／取り込める人と指定の保存を確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/039_assert_shift_import.sql

echo "== 希望休の申請（050） =="
# 会社設定・締め切り・重複・見える人・承認で提出対象から外れること・自分の分・役職での対応を確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/040_assert_leave_requests.sql

echo "== シフト表とスプレッドシートの連携（051） =="
# 取り込み直しても承認した希望休が残る／書き込みの結果を残せる人／スプレッドシートを登録できる人を確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/041_assert_shift_sheet.sql

echo "== 社内規定（054） =="
# 登録・直す・消すはオーナーだけ／規定ごとの見られる人／差し替えの前の場所／他社と監査ログを確かめる。
psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/test-harness/043_assert_company_policies.sql
