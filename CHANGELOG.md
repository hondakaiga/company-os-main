# CHANGELOG

Company OS の変更履歴。
**顧客に引き渡した世代を追跡するためのファイル**です。引き渡し時点の版は `VERSION` に記載されます。

書式は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/) に準拠し、
バージョンは [セマンティック バージョニング](https://semver.org/lang/ja/) に従います。

---

## [Unreleased]

### Added

- **差し戻し・下書きの経費を本人が直せる画面** `/expenses/[id]/edit`
  - 申請と同じフォームを、いまの内容を入れた状態で開く。「直して申請する」「保存だけする」
  - 直せるのは本人の下書き・差戻しだけ（RLS `expenses_update` と同じ線）。交通費の行は交通費の画面で直す
  - 領収書は追加のみ（添付済みは消さない。電子帳簿保存法）
  - 監査ログ `expense.updated`（直す前と後の金額・日付・分類・支払方法・状態）
- **実績の画面に交通費の月間集計**（全体の社員別の表と、社員ごとの画面）
  - その月の交通費の合計（人ごとの累計だけ。日ごとはカレンダーで見る）
  - 数えるのは申請済み・承認済み・精算中・精算済みだけ（`summarizeTransportByMember`、単体テスト 5 件）
- **実績の代理入力の入口**: 全体の提出状況（今日・昨日の未提出）と社員ごとの画面に「代わりに登録」
- **カレンダー（実績 →「カレンダー」、旧「出勤予定」）で出勤予定・実績・交通費をまとめて扱う**
  （交通費は会社設定 `performance_transport_input`、既定 off）
  - まだ来ていない日は押すたびに出勤予定が付く／外れる。今日までの日は押すとその日の欄が開き、
    実績の状態（稼働あり・休み・未提出）、出勤予定、交通費（金額・区間）を見て直せる
  - 交通費は今日までの日だけ。保存した時点で申請する（`pickCalendarTransport`。保存は `app.save_transport_expenses`、同じ日は 1 件）
  - 空欄・変わっていない日・申請済み以降の日は触らない。前回の金額は押したときだけ入れる（開いただけで申請されない）
  - 監査ログ `expense.transport_saved`（`from: calendar`）
  - 一時的に実績の登録画面の一番上に交通費の欄を置いたが、利用者の指示で外した（日ごとの入力はカレンダーに集約）
- **実績の「クライアント」（発注元）を会社設定で使う／使わないを選べるようにした**（`performance_client_enabled`、既定 off）。
  実績の標準は「どの現場で・だれが・何件」。off の会社では登録画面にクライアントの欄が出ず、取引先が無くても登録できる。
  on の会社ではこれまでどおり必須で、キャリア別の画面にクライアント別の表が出る。
  マイグレーション `028_performance_client_optional.sql`（`client_id` を空にできるようにし、`app.save_performance_day` が会社設定を見る）
- **ホームページ `/about` とプライバシーポリシー `/privacy`**（ログイン前に開ける。ADR 0015）。
  Google のログイン設定を「外部・本番環境」にするのに必要。Gmail の社員が `403: org_internal` で止まっていたため
- **メンバーの表示名をいつでも変えられるようにした**（設定 → メンバーのカードで書き換えて「変更」。オーナーのみ）。
  メンバーの一覧は表をやめ、1 人 1 枚のカードにした（PC は横並び、スマホは 1 列。ロール変更と停止は最下段に横並び、停止は確認つき）。
  画面右上の名前も、Google の氏名より会社で付けた表示名を優先する。監査ログ `member.display_name_changed`
- **メンバーの一覧を「メンバー」「停止中」のタブに分けた**（設定 → メンバー、`?tab=stopped`）。
  停止中の人と同じアドレスを招待しようとすると、再開の場所を案内する（`validateInvite`、単体テスト 2 件）
- **承認待ちに「交通費をまとめて承認」**
  - 立替者ごとの件数・合計を見て一括で承認。承認するのは画面に出ていた交通費のうち、いまも承認待ちの分だけ
    （サーバーで読み直して選ぶ。`pickBulkTransportApprovals`）。自己承認の設定に従う。上限 200 件
  - 1 件ずつ `app.decide_expense` を呼ぶ（権限・同時実行の判定は 1 件ずつと同じ）。監査ログも 1 件ずつ（`bulk: transport`）
  - LINE は立替者ごとに 1 通（合計金額）にまとめる
  - 承認待ちの読み込みを 100 件 → 1000 件に（交通費が毎日届くため）

- **LINE でのログインと、LINE の中で開く入口（LIFF）**（ADR 0014。LINE 段 2・段 3）
  - ログイン画面に「LINE でログイン」（認可コード + PKCE + state + nonce）。Google ログインは残す
  - LIFF の入口 `/liff/<組織>/<行き先>`。リッチメニューから開くと、ログイン画面を通らずに
    既存の画面（経費の申請・交通費・実績）へ入れる。申請専用の画面は作らない
  - **使えるのは通知の連携（6 桁コード）を済ませた人だけ。** 作るセッションは、その人が
    Google でログインしたときと同じユーザーのもの。メンバー確認・ドメイン制限・ロール・RLS は変わらない
  - 連携を解除すると、その時点で LINE ログインもできなくなる。同じ LINE が別々の人に
    連携されていたら断る（`decideLineLogin`、単体テスト 33 件）
  - ID トークンは LINE の検証 API に確かめさせ、発行者・宛先・期限・nonce をこちらでも確かめる。
    LIFF のログイン API は JSON と同一 Origin だけを受け付ける（ログイン CSRF 対策）
  - 設定 → LINE 連携に「LINE でのログイン（準備）」。LIFF アプリを LINE の API で自動作成し、
    ID を会社設定に保存する。チャネルの値の誤りを「接続を確認する」で検出する。
    コールバック URL とリッチメニューに貼る URL をこのアプリの URL から組み立てて表示する
  - 会社設定 `line_login_enabled`（既定 off）/ `line_liff_id`
  - 環境変数 `LINE_LOGIN_CHANNEL_ID` / `LINE_LOGIN_CHANNEL_SECRET`（通知用とは別の LINE ログインチャネル）
  - 監査ログ `auth.line_login`（入口 web / liff を記録）/ `line.liff_created`
  - 秘密キーを使ってよい場所に `src/modules/line/login.ts` を追加（ログイン前は RLS の下で何も読めないため）
  - 要件 4-1 を改訂、ADR 0003 を見直し、`docs/deployment.md` 7-5・`docs/operations.md` 3-8・説明書を更新
  - DB のマイグレーションは無し

- **利用者向けの説明書 2 種**（`docs/manual/`）
  - `member-guide.md` … 社員向け。ログイン、経費の申請、領収書の撮り方、交通費、実績、出勤予定、
    給与明細、LINE 連携。スマホの画面を前提に書く
  - `admin-guide.md` … 管理者向け。画面の順（初期設定 → 日々の業務 → 運用）。
    LINE の通数の数え方・無料枠・上限で静かに止まること・プランと料金を含む
  - `README.md` … 書くときの決まり（会社固有の値を書かない、表記を画面とそろえる）と、
    説明書に数字で書いてある値の出どころ
  - 画面に無い機能・未修正の不具合は「現在の制限」として明記した（`docs/handover.md` 5-1）

- **LINE 通知の宛先を出来事ごとに指名できるようにする**
  - 会社設定 `line_event_recipients`（`{ "invoice_sent": ["<メンバーID>"] }` の形）
  - 空か未設定なら admin / owner 全員に送る（設定しなくても届く状態が既定）
  - **本人宛の出来事（承認・差し戻し・精算・給与明細）は宛先を変えられない**
    （他人へ回せる余地を作らないため）
- **実績の通知 2 種（1 日 1 回まとめて）**
  - `performance_daily_summary` … その日の提出状況を管理者・指名された人へ 1 通。
    「対象 10 名 ／ 提出 8 名 ／ 未提出 2 名（名前）」の形。全員そろっていればそう伝える
  - `performance_reminder` … 同じ時刻に、未提出の本人へ 1 通だけ催促
  - 送る時刻は会社設定 `performance_daily_notice_hour`（0〜23・JST、既定 22 時）。
    Cron `/api/cron/performance-daily` を毎時走らせ、その時刻の会社にだけ送る
  - **登録のたびには送らない**。「人数 × 出勤日数」ぶん通数が増え、
    無料枠 200 通をすぐ使い切るため
  - その日の提出対象が 0 名なら何も送らない
  - 判定は画面と同じ `submissionStatus()` を使う（画面と通知がずれない）
- **LINE 連携の画面に「自分にテスト送信」**
  - 本番のデータを作らずに、通知が届くかだけを確かめられる（無料枠 1 通を消費）
- **業務の出来事から LINE 通知を呼ぶ配線**（経費の申請・承認・差し戻し、精算、
  請求書の送信、給与明細の発行）

- **LINE 通知（段 1）** — 公式アカウントから本人の LINE へ通知を送る
  - マイグレーション `026_line.sql`
    - `line_accounts`（メンバーと LINE の紐付け）/ `line_messages`（送信記録）
    - `app.issue_line_link_code()` … 本人が 6 桁のコードを出す（10 分有効）
    - `app.link_line_account()` … Webhook からコードを照合して紐付ける。
      同じ LINE が別の人に紐付いたら古い方を自動で外す（誤送信の防止）
    - `app.mark_line_blocked()` / `app.record_line_message()` / `app.line_sent_this_month()`
    - 閲覧は本人と admin 以上だけ（給与明細と同じ線引き。`can_view_all` を使わない）
    - 書き込みはすべて `app.*` 経由。画面から直接 INSERT / UPDATE できない
  - Webhook `/api/webhooks/line`（署名検証 → 連携コードの照合 → 返信）
  - 画面「LINE 連携」`/settings/line`（本人の連携・解除、管理者には全員の状況と残り通数）
  - 会社設定 `line_enabled`（既定 off）/ `line_notify_events`（既定は空＝何も送らない）/
    `line_monthly_quota`（既定 200）/ `line_add_friend_url`
  - 環境変数 `LINE_CHANNEL_SECRET` / `LINE_CHANNEL_ACCESS_TOKEN`
  - 無料プラン（月 200 通）に達したら送信をやめ、記録だけ残して画面に警告を出す
  - 給与明細の通知には金額を書かない（ロック画面に出るため）
  - 検証 `supabase/test-harness/030_assert_line.sql`（28 件）、単体テスト 42 件

- **給与明細 / 支払明細書** — 雇用と業務委託の両方に対応し、PDF を本人へメールで送る
  - マイグレーション `025_payslips.sql`
    - `payslips` / `payslip_items`（合計は行から計算。控除も正の数で持つ）
    - `app.save_payslip()` / `begin_payslip_send()` / `finish_payslip_send()` / `discard_payslip()`
    - 番号は `invoice_counters` を `doc_type = 'payslip'` で使い、請求書とは別の連番
    - 送信済みは内容も行も凍結。破棄だけは可能（誤りを直す唯一の方法）
    - 閲覧は本人と admin 以上だけ（`can_view_all` を使わない。`docs/database.md` 4-14）
  - 画面「給与明細」`/payslips`（一覧 ／ 作成・修正 ／ 詳細＋PDF＋送信 ／ PDF）
  - capability `payslip.manage`（admin 以上）、監査ログ 5 種
  - 会社設定 `payslip_enabled`（既定 off）/ `payslip_number_prefix` /
    `payslip_mail_subject_template` / `payslip_mail_body_template`
  - メール本文に金額を書かない（誤送信と転送を考える）。BCC の控えも送らない
  - 検証: `050_assert_invoices.sql` に 33 アサーション、単体テスト 35 件、PDF の生成 4 件
  - ADR `docs/decisions/0012-payslips.md`

- **交通費** — 経費の中に「出勤日ごとに 1 行」で入れる画面を追加
  - マイグレーション `024_transport_expenses.sql`
    - `expenses` に `is_transport` / `transport_site_id` / `transport_destination` /
      `transport_route` / `transport_round_trip` を追加（別の表にせず、承認・精算は既存のまま）
    - `v_expense_settlement_status` — 交通費は「領収書なし」で要確認にしない（公共交通機関特例）
    - `app.guard_expense_update()` — 精算済みの行は交通費の欄も凍結
    - `app.save_transport_expenses()`（1 か月ぶんをまとめて保存。日付ごとに 1 行。
      下書きと差戻しだけ書き換え、金額 0 で取り消し。自分の分は member、他人の分は admin）
  - 画面「交通費」`/expenses/transport`（実績を登録した日が並ぶ。月の切り替え、
    「同じ金額を出勤日すべてに入れる」、合計の即時表示、申請／下書き保存）
  - 会社設定 `transport_category_code`（既定 `travel`）
  - 監査ログに `expense.transport_saved` を追加
  - 検証: `020_assert_rls.sql` に 18 アサーション、単体テスト 17 件
  - `docs/database.md` 4-13

- **出勤予定（シフト制への対応）** — 提出対象を曜日ではなく「月ごとの出勤日」で決められるようにする
  - マイグレーション `023_performance_schedule.sql`
    - `performance_submission_settings.uses_schedule`（決め方を「曜日」「出勤予定」から選ぶ）
    - `app.set_submission_schedule()`（1 か月ぶんを 1 回で置き換える。月の外の日付は無視）
    - `app.set_submission_exception()` / RLS を緩め、**自分の予定は本人（member 以上）も入力可**。
      他人の分は admin 以上（DB 関数と RLS の両方で判定）
  - 画面「出勤予定」`/performance/schedule`（月のカレンダーを押して選び、最後に 1 回保存。
    「月〜金を足す」「土日を足す」「前月と同じにする」の改ら付き。先月・今月・来月）
  - 提出設定に「決め方」の選択と、シフト制の人の「今月の予定が未入力」表示
  - 実績タブに「出勤予定」（member 以上）
  - 検証: `025_assert_performance.sql` に 18 アサーション、単体テスト 21 件
  - 背景: 先方への確認（2026-10-07）で全員が固定曜日ではないと判明。
    `docs/database.md` 4-12

- **未入金の可視化** — 発行した請求書の入金を記録し、回収できていない金額を見えるようにする
  - マイグレーション `022_invoice_payments.sql`
    - `invoice_payments`（追記のみ。1 行 1 入金。分割入金・手数料差引に対応。
      訂正は行を消さず `voided_at` を立てる。金額・日付は後から変更できない）
    - `v_invoice_receivables`（送信済み請求書ごとの請求額・入金済み額・未入金額）
    - `v_invoice_receivable_dashboard`（会社全体の未入金を 1 行で返す）
    - `app.record_invoice_payment()` / `app.void_invoice_payment()`
      （admin 以上。残額を超える入金と未来日付は断る）
  - 画面「未入金」`/invoices/unpaid`（合計・期日超過・滞留の区分・取引先ごと・請求書ごと）。
    請求書の詳細画面に「入金」欄（記録・履歴・取り消し）
  - 請求書タブに「未入金」を追加（全件を見られる人のみ）
  - 監査ログに `invoice.payment_recorded` / `invoice.payment_voided` を追加
  - 検証: `050_assert_invoices.sql` に 30 アサーション、単体テスト 22 件
  - ADR `docs/decisions/0011-invoice-payments.md`

- **実績管理（Phase 1）** — 業種特化機能。会社設定 `performance_enabled` で切り替える（既定は無効）
  - マイグレーション `018_performance.sql`
    - `performance_carriers`（キャリアマスタ。会社ごとに登録。使う実績項目を 6 つの boolean で持つ）
    - `performance_sites`（現場マスタ。同名でもキャリアが違えば別物）
    - `performance_days`（1 人 × 1 日の稼働。部分一意インデックスで 1 日 1 レコードを保証）
    - `performance_entries`（実績明細。`(site_id, carrier_id)` の複合外部キーでキャリアの矛盾を DB が拒否）
    - `performance_submission_settings`（提出設定。admin が人ごとに曜日まで決められる）
    - `v_performance_monthly_by_member`（件数と稼働人日を整数で返すだけのビュー）
    - `app.save_performance_day()` / `delete_performance_day()` / `set_submission_setting()` / `today_jst()`
  - 画面 7 本（自分の実績 ／ 登録 ／ 詳細・編集 ／ 全体サマリーと提出状況 ／ 登録者別 ／ 提出設定 ／ CSV）
    および設定の「実績のマスタ」
  - capability `performance.create`（member 以上）/ `performance.manage`（admin 以上）
  - 上部メニューに 6 つ目のタブ「実績」（有効な会社のみ。無効なら従来の 5 つに戻る）
  - 監査ログに実績・マスタ・提出設定の操作を追加
  - 検証: `025_assert_performance.sql`（78 アサーション）、単体テスト 129 件
  - ADR `docs/decisions/0010-performance-management.md`、受入手順 `docs/acceptance-performance.md`
- `src/components/choice-group.tsx` — ワンタップの選択肢を共用部品に切り出し（経費の申請フォームから移動）
- `src/modules/shared/domain/csv.ts` — CSV のエスケープ・BOM・CRLF を共通化（経費と実績の両方が使う）

### Changed

- `buildMenu()` が会社設定による機能の出し分けを受け取るようになった（`buildMenu(role, flags)`）
- 経費の月次集計 CSV が共通の CSV モジュールを使うようになった（出力内容は変わらない）

### Fixed

- **交通費の「領収書なし」を要確認に数えていた**（承認待ち・経費の詳細・月次集計・月次レポート）。
  交通費は領収書が無いのが普通なので数えない。1 日 30,000 円を超える日だけ数える（`isReceiptMissing`）
- 承認待ちの「申請日時」が UTC の生の値で出ていたのを、日本時間の表示にした

- **CI の「2 社目の検証」が日本時間の 0〜9 時だけ落ちていた**（テストの誤り。本番の動きは正しい）。
  入金の「未来の日付は断る」を `current_date + 1`（DB の時間帯 = UTC）で試していたため、
  その時間帯は日本時間の今日になり断られなかった。関数と同じ `app.today_jst() + 1` に直した
- **給与明細は、送ってから本人に見せる**（マイグレーション `027_payslip_visibility.sql`）。
  以前は作りかけ（下書き・送信待ち）や送る前に破棄した明細が本人の一覧に出ていた。
  本人に見せるのは `sent_at` のあるものだけにし、明細の行も同じ条件にした。検証 3 件を追加
- 新しく申請した経費で、承認者への LINE 通知（`expense_submitted`）が送られていなかった（再申請のときだけ送っていた）
- 「出勤予定で決める」人の提出対象が、自分の実績・社員ごとの画面で曜日の設定（「なし」など）として出ていた
- 月次集計の要確認の案内が、存在しない「修正」画面へ誘導していた

- **2026-10-09 以降、push してもデプロイされていなかった。** 実績のお知らせの Cron を毎時（`0 * * * *`）にしたため、
  Vercel の無料プラン（Hobby）がデプロイ全体を拒否していた。1 日 1 回（`0 13 * * *` = JST 22 時台）に戻し、
  `check:vercel` が 1 日に 2 回以上動く式を止めるようにした（Pro の顧客は `ALLOW_SUBDAILY_CRON` で許可）。
  Hobby のままでは送る時刻は 22 時で固定になるため、設定画面に注意書きを出した

- 実績の件数欄が常に `0` で埋まっており、入力のたびに `0` を消す必要があった。
  空欄のまま出し、空欄は 0 件として登録するようにした
  （サーバ側は以前から空欄を 0 として読んでいるため、挙動は一致する）
- 実績を登録したあとも入力欄に数字が残り、登録できたか分かりにくかった。
  登録後は結果と次の操作（一覧へ／別の日を登録する）だけを出すようにした。
  「別の日を登録する」で入力は初期化される
- **提出義務を「日単位」でも決められるようにした**（マイグレーション `019_performance_submission_exceptions.sql`）
  - 曜日の設定（人 × 曜日）だけではシフトが不定の人を扱えず、
    休みの日がすべて「未提出」として並んで提出状況の画面が使われなくなるため
  - `performance_submission_exceptions`（人 × 日。曜日の設定より強い。事前・事後どちらでも置ける）
  - `app.set_submission_exception()`（admin 以上。`target_clear` で取り消し、曜日の設定に戻る）
  - 入口は 2 つ: 全体サマリーの提出状況の表から 1 クリック、提出設定の画面で日付を指定
  - 監査ログ `performance_submission.exception_changed`
  - **実績の集計には影響しない**（対象外にした日の実績も稼働日数・案件数・生産性にそのまま入る）
  - 検証: `025_assert_performance.sql` に 13 アサーション、単体テスト 7 件、受入手順 5-3（10 項目）
- 「案件数」の計算式を **MNP + 新規 + UP** に確定した（従来は 6 項目の合計を暫定としていた）。
  移植元の全体サマリー「案件・イベント数」とキャリア別タブの「合計件数」に合わせたもので、
  クレカ・でんき・光は含まない。生産性の分子（MNP + 新規）とは範囲が違うため、
  `CASE_COUNT_ITEMS` と `PRODUCTIVITY_ITEMS` を別の定数に分けた
- 実績を詳細画面から削除すると「404 This page could not be found.」が出ていた。
  削除した画面はもう開けないため、一覧へ戻して「削除しました」を出すようにした
- 日付の判定に JST を使う `app.today_jst()` を追加。
  Supabase の既定タイムゾーンは UTC のため、`current_date` では
  JST の朝 9 時より前に当日分を入力すると「未来の日付」として弾かれる

- リポジトリ雛形（Next.js / TypeScript / Vitest / ESLint / CI / Dependabot）
- 設計ドキュメント一式（`docs/`）と ADR
- `CLAUDE.md` / `AGENTS.md`（会社固有ロジックの禁止を明文化）
- Supabase マイグレーション 001〜010
  - 基盤（組織・ユーザー・所属・部署・会社設定）
  - マスタ（取引先・支払サイト・勘定科目・ファイル・外部連携）
  - 監査ログ（追記のみ）
  - 承認基盤
  - 経費・領収書・AI 読取結果
  - 精算（追記のみ・逆仕訳による取消）
  - 請求書・明細・採番
  - 受領請求書・メール送信記録
  - 集計ビューと電子帳簿保存法の検索ビュー
- 全テーブルの RLS と、組織分離の自動検証（`supabase/test-harness/020_assert_rls.sql`）
- RLS の設定漏れ検出スクリプト（`scripts/check-rls.ts`）
- 認証（ステップ2）
  - Google OAuth。スコープは openid / email / profile のみ（審査不要）
  - middleware でセッション更新と未ログインの遮断
  - 業務画面のレイアウトでメンバー登録を確認し、未登録は /no-access へ
  - 招待済み（invited_email）のメンバーに初回ログインで user_id を紐付け
  - LINE 内蔵ブラウザのエラーを検知して外部ブラウザで開く案内を表示
- 監査ログ基盤（ステップ3）
  - 記録経路を modules/audit/record.ts の 1 箇所に集約
  - 記録可能な操作を文字列リテラルで固定
- ESLint による層の境界の強制
  - service_role クライアントは画面から import できない
  - ドメイン層は DB・環境変数・現在時刻に触れない
- DB スキーマからの型生成（scripts/gen-db-types.ts、supabase CLI 不要）
- 組織設定 UI（ステップ4）
  - 会社情報 / 振込先 / 請求書 / メール / 経費・精算 / ファイル区分 / 認証
  - メンバーの招待・ロール変更・停止（最後のオーナーを守る）
  - 勘定科目の追加・編集・有効無効（「わからない」科目は無効にできない）
  - 取引先マスタ（請求先と支払先を共用、区分・支払サイト）
  - すべての更新が「認証 → 権限 → 検証 → 業務処理 → 監査ログ」を通る
- ファイル抽象化と画像検証（ステップ5）
  - `FileStorageProvider` インターフェースと Supabase Storage 実装
  - 保存先の違いを呼び出し側が意識しない構造（Drive はステップ12で追加）
  - 実バイト列からの形式判定（拡張子・申告 MIME を信用しない）
  - 電子帳簿保存法スキャナ保存の要件判定
    - 書類サイズから実効 dpi を算出し 200dpi 未満を拒否
    - カラー判定を 2 段階に（メタデータ + 画素の色差）
    - 原本は再圧縮せず保存、サムネイルは別ファイル
    - 入力期間の超過を警告
  - 非公開バケットと組織単位のアクセス制御（migration 011）
  - 実画像を生成して検査を通す統合テスト
- 経費申請（ステップ6）
  - 経費一覧・申請フォーム・詳細画面（社員が使う最初の画面）
  - 領収書を先に預かってからフォームを埋める 2 段構成
  - 書類サイズを選んで解像度を判定し、要件を満たさない画像は受け付けない
  - 税率「不明」・科目「わからない」・領収書「なし」は警告のみで申請を止めない
  - 「その他」の立替者は個人立替にできない（画面・DB の両方で拒否）
  - 本人が自分の未精算額を確認できる
- AI 読取（ステップ7）
  - OpenAI / Claude を交換可能にする抽象化（SDK を使わず fetch で実装）
  - 領収書アップロード直後に読取を実行し、フォームを自動入力
  - AI 出力の正規化（和暦・全角・カンマ・円記号）と、直せない値の破棄
  - 勘定科目はあいまい一致させず、外れたら人間に選ばせる
  - AI が入れた欄に印を付け、金額は信頼度に関係なく確認を促す
  - extracted と accepted の両方を ai_reviews に保存し誤読率を測れるように
  - 原本ではなく縮小画像を送信（費用と時間の抑制）。PDF は送らない
  - AI 未設定・失敗でも経費申請は通常どおり動く
  - `docs/ai-setup.md`（API キーの取得手順・費用の暴走対策・精度の測り方）
- 承認フロー（ステップ8）
  - 承認待ち一覧と、経費詳細からの承認・差戻し・却下
  - 承認履歴の表示（追記のみ・書き換え不可）
  - 判定を DB 関数 `app.decide_expense()` にまとめ、ステータス更新と
    履歴記録を原子的に実行（片方だけ成功する状態を作らない）
  - 行ロックにより同時承認を防止（後から来たほうは「処理済み」で弾かれる）
  - 立替者本人の自己承認を禁止（会社設定で許可も可能）
  - 差戻しにはコメントを必須化
  - 却下は再申請できないため確認ダイアログを表示
  - 承認・差戻し・却下を監査ログに記録
- 承認の判定を RLS テストで検証（19 項目）
- 型生成が public スキーマの関数も出力するように
- 経費申請の制約を RLS テストに追加
- 書き込み権限の自動検証を RLS テストに追加
  - 会社設定は owner のみ、マスタは admin 以上
  - クライアントから監査ログを直接書き込めないこと
  - 経費を物理削除できないこと
- ドメイン純粋関数と単体テスト
  - 消費税計算（税率ごとに 1 回だけ端数処理）
  - 明細のテキスト一括入力パーサ
  - 支払期日の自動計算
  - 請求書番号の組み立て
  - 宛名と敬称
  - 保存ファイル名・保存パス
  - 会社設定の型付きアクセサ
  - ログイン可否とロール権限の判定
  - メンバー招待の検証（最後のオーナー保護）
  - フォーム入力の正規化
  - 領収書画像の要件判定（解像度・カラー・入力期間）
  - 経費の入力検証・ステータス遷移・未精算判定
  - AI 出力の正規化と勘定科目の対応づけ
  - 承認の拒否理由の説明文

- 精算（ステップ9）
  - 社員別の未精算一覧と、経費を選んでの一括精算
  - 精算の実行と取消を DB 関数 `app.execute_settlement()` / `app.reverse_settlement()` に集約
    （精算レコード・明細・経費のステータスを原子的に更新）
  - 取消は元レコードを書き換えず、負の金額の逆仕訳で表現（電子帳簿保存法）
  - 取消した経費は承認済みに戻り、正しい内容で精算し直せる
  - 精算の実行・取消を監査ログに記録
- ダッシュボード（ステップ10）
  - 承認待ち・返金待ち・未精算・精算済みを分けて表示
  - 社員別の未精算額（管理者）と、本人の未精算額（全員）
  - 「要確認」（税率不明・領収書なし・勘定科目わからない）の件数
- 月次集計メール（ステップ11）
  - Vercel Cron から毎日実行し、会社ごとの送信日に当たる組織にだけ送信
  - 立替者別・支払方法別・勘定科目別の集計と「要確認」件数
  - 同じ月の二重送信を idempotency key で防止
  - 送信記録を email_messages に保存
- Google Drive / Sheets 連携（ステップ12）
  - 会社ごとに ON/OFF できる。**全部 OFF でも全機能が動く**
  - サービスアカウント方式（OAuth 審査が不要・トークンが失効しない）
  - SDK ではなく fetch で呼ぶ（顧客の保守対象を増やさないため）
  - Drive: 保存先は `FileStorageProvider` の背後にあり、呼び出し側は保存先を意識しない
  - Drive: 設定不備のときは Supabase Storage に落として業務を止めない
  - Drive: 保存後に持つのはファイル ID のみ。Drive 側でフォルダを動かしても追跡できる
  - Drive: 閲覧は権限確認付きの Route Handler 経由（共有設定を緩めない）
  - Sheets: 一方向・全件上書き。シート側の編集は正本データに影響しない
  - Sheets: 利用者の入力が数式として解釈されないよう無害化して書き出す
  - ON にするとき実際に書き込めるかを確認し、権限不足ならその場で弾く
- 2 社目の検証（ステップ13）
  - `npm run verify:second-company` で、業種も設定も違う 2 社を実際に立ち上げ、
    申請 → 承認 → 精算まで通し、データが混ざらないことを確認
  - ハードコード検査 `npm run check:hardcoding`
    （会社名・登録番号・金融機関名・組織 ID での分岐・端数処理の直書きを検出）
  - CI に「2 社目の検証」ジョブを追加
- 受入テスト（ステップ14）
  - `docs/acceptance.md`: 完成条件 14 項目それぞれの確認方法
  - 自動で確認できる 9 項目を `supabase/test-harness/040_assert_acceptance.sql` に集約
  - 残る 5 項目（Google ログイン / アップロード / AI / Drive / Sheets）は手順を明文化

### Removed

- 未使用の依存 `googleapis` と `resend`
  （どちらも fetch で直接呼ぶ方針のため。顧客の保守対象を減らす）

### Notes

- **Phase 1 のステップ 0〜14 の実装が完了しました。**
- 完成条件 14 項目のうち 9 項目は自動で検証されます（`npm run verify:second-company`）。
- 残る 5 項目は実機・API キーが必要です。手順は `docs/acceptance.md`。
  - **AI 読取には API キーの設定が必要です**（`docs/ai-setup.md`）。未設定でも手入力で動きます。
  - **Drive / Sheets 連携にはサービスアカウントの鍵が必要です**（`docs/deployment.md` 6 章）。
    未設定でも全機能が動きます。
- **LINE 経由ログインの実機検証が未実施です**（`docs/line-verification.md`）。
- 請求書モジュールはスキーマとドメインロジックのみ実装済み。UI は Phase 3。
