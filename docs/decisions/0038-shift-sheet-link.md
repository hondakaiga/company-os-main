# 0038. シフト表とスプレッドシートの連携

- 状態: 採用
- 日付: 2026-12-04
- 関連: migration 051、ADR 0037（希望休。Vertex の ADR 0035 を移した）、ADR 0035（シフト表の取り込み）。Vertex では migration 052・ADR 0038
  - `src/modules/performance/domain/shift-sheet.ts`（シートの選び方・書く場所の判断の純粋関数）
  - `src/modules/performance/shift-sheet.ts`（Google とのやり取り）・`leave-sheet-sync.ts`・`shift-sheet-actions.ts`
  - `src/lib/google/sheets.ts`（`listSheetTitles`・`readSheetValues`・`writeCell` を足した）
  - `src/app/(app)/performance/schedule/import/shift-sheet-panel.tsx`、`src/app/(app)/performance/leave/leave-sheet-form.tsx`
  - `supabase/test-harness/041_assert_shift_sheet.sql`、`tests/unit/shift-sheet.test.ts`

## 背景（利用者の指示 2026-12-04）

> シフトは基本的に各社スプシで管理している場合が多くそれを自動で読み取り反映できるような機能があると最強です。
> そこに今ではLINEや口頭で行っている希望休の提出をRakumyからでき、管理者以上がシフトに反映できるようになればいいかと考えています。

確かめたこと:
- スプレッドシートは、会社が Rakumy のサービスアカウントに編集者として共有する（案 a。Apps Script は使わない）
- Rakumy の画面だけで完結させる（案 A。Claude からの操作は後で足せる）
- 元本と Vertex の両方に入れる

## 決定

1. **会社ごとに 1 つのスプレッドシートを登録する。** `organization_settings.performance_shift_sheet`
   （`spreadsheet_id`・`sheet_name`（`{year}`・`{month}`・`{mm}` の決まり。null なら月の名前のシートを探す）・`leave_symbol`（既定「休」））。
   登録・解除は「シフトを取り込む」の人（`app.save_shift_sheet_source`。取り込みの指定（049）と同じ扱い）。
   保存の前に、サービスアカウントで開けるかを確かめる。
2. **読むのは取り込みの画面のボタン。** 「◯年◯月のシートを読み込む」で読んだ値を、貼り付けた表と同じ形にそろえ、
   そのあとの推測・確認・取り込みは 049 のまま。読み方が 2 通りに分かれないようにするため。
3. **自動で取り込まない（今回）。** シフト表は会社ごとに形や記号が違い、新しい名前・記号が出たときに人が確かめないと
   別人の予定を書き換えるおそれがある。また Vercel Cron と DB の関数（ログインした人で判定）の作りを変える必要がある。
   読み込みはボタン 1 つにして、確認の画面を必ず通す。定期の自動読み込みは、需要を見て次の段階で足す。
4. **承認した希望休をシフト表に書く。** 承認の操作のあと（サーバー）で、その人・その日のマスを探して書く。
   - 場所の探し方は取り込みと同じ（表の形の推測・覚えた名前の当て方）
   - 空欄 → 記号を書く／休みの記号 → そのまま（書いたのと同じ扱い）／出勤の記号 → **書き換えない**（`conflict`）
   - 書けなくても承認は取り消さない（要件 8-4: 連携が無くても業務は続く）。結果を申請の行に残し
     （`sheet_status`・`sheet_note`・`sheet_checked_at`。書くのは `app.record_leave_sheet_result` だけ）、
     一覧の「シフト表に書き込む」「シフト表を上書きする」でやり直す
   - 書くのは 1 マスだけ（`valueInputOption=RAW`）。ほかのマス・シートには触らない
5. **取り込み直しても、承認した希望休は消さない。** `app.import_shift_schedules` を作り直し、承認した希望休の日は
   表で出勤でも「希望休（承認）」の対象外のまま残す（結果の `leave_kept` に日数）。ADR 0035 の制限を解消した。
6. 監査ログ: `performance_shift_sheet.updated`（登録・解除）、`leave_request.sheet_synced`（書き込みの結果）。

## セキュリティ

- サービスアカウントの鍵は今までどおり環境変数 `GOOGLE_SERVICE_ACCOUNT_JSON` だけ。新しい鍵・スコープは増やさない
  （`spreadsheets` スコープは経費の書き出しで使っているもの）。
- サービスアカウントは、会社が共有したスプレッドシートしか開けない。編集者の権限が要るのは希望休の 1 マスを書くため。
- 書き込みの判断（承認済みか・「希望休に対応する」か）は DB の関数でも確かめる。
- 書き込みの関数（`syncLeaveToSheet`）は `'use server'` のファイルに置かない（画面から任意の引数で呼べる入口にしないため）。

## 制限

- 1 社に 1 つのスプレッドシート。店舗ごとに別のファイルを使う会社は、今は 1 つにまとめてもらう。
- Google スプレッドシートだけ（Excel・Numbers は今までどおり貼り付けで取り込む）。
- 出勤の記号のマスを上書きするかは人が決める（自動では上書きしない）。
