# 利用者向けの説明書

このフォルダは、**システムを使う人が読む説明書**です。
`docs/` のほかのファイルは開発者向けです。

| ファイル | 読む人 | 内容 |
|---|---|---|
| [preparation-guide.md](preparation-guide.md) | 導入先（構築の前） | 「導入前のご準備のお願い」。ご記入シート、各サービスへの登録、構築する人の招待、有料プラン、当日の流れ |
| [member-guide.md](member-guide.md) | 社員（一般） | ログイン、経費の申請、領収書の撮り方、交通費、実績の登録、出勤予定、給与明細、LINE 連携。**スマホの画面が前提** |
| [admin-guide.md](admin-guide.md) | 管理者・オーナー | 会社設定、メンバー、マスタ、承認、精算、請求書、未入金、受領請求書、実績の確認、給与明細、LINE 通知の運用と規模感。**画面の順** |
| [setup-guide.md](setup-guide.md) | 構築する人 | 事前準備、構築ツール（`npm run setup:company`）の実行、メールの DNS の登録と切り替え、ログインの確認、任意の機能の仕上げ、引き渡しと権限の返却 |

導入先に渡すのは上の 3 つです。`setup-guide.md` は構築する人だけが使います。

## Word 版（`word/` フォルダ）

導入先に渡す Word のファイルは、`word/` に**いつも同じ名前で上書き**して置きます。
説明書を直したら Word 版も作り直して上書きし、同じコミットに入れます（GitHub に履歴が残るので、前の版にも戻れます）。
あわせて、構築する人の Mac の「書類」→「Company OS 説明書」→「完成版」に、Word と PDF を「（完成版 vX.Y）」の名前で置きます（Finder からすぐ開けるようにするため）。**このフォルダには完成版だけを置きます。** 版を上げたら古い版は削除し、作業中のものは置きません（履歴は GitHub に残ります）。

| ファイル | 元の説明書 | 渡す相手 |
|---|---|---|
| `導入先用 ご記入シート.docx` | `entry-sheet.md` | 導入先（記入して営業に返信） |
| `導入先用 導入前のご準備のお願い.docx` | `preparation-guide.md` | 導入先（構築の前）（Web 版 `web/preparation.html` が元。`preparation-guide.md` は `python3 scripts/manual/prep-to-md.py` で Web 版から作り、そこから Word 版を作る。Web 版を直したら一緒に作り直す） |
| `管理者用 使い方ガイド.docx` | `admin-guide.md` | 導入先の管理者・オーナー（引き渡しのとき） |
| `メンバー用 使い方ガイド.docx` | `member-guide.md` | 導入先の社員（引き渡しのとき） |
| `自分用 構築手順書.docx` | `setup-guide.md` | 構築する人だけ（導入先には渡さない） |
| `自分用 構築手順書（スライド）.pptx` | `setup-guide.md` の要点 | 構築する人だけ。手順書を直したら、スライドも合わせて直す |

**作り方**（Word 版。`pandoc`・`python-docx`・LibreOffice が要ります）

```bash
python3 scripts/manual/build-docx.py docs/manual/member-guide.md /tmp/m.docx member '使い方ガイド（社員向け）' '社員の皆さま向け'
python3 scripts/manual/update-toc.py /tmp/m.docx 'docs/manual/word/メンバー用 使い方ガイド.docx'
python3 scripts/manual/build-docx.py docs/manual/admin-guide.md /tmp/a.docx admin '使い方ガイド（管理者向け）' '管理者・オーナー向け'
python3 scripts/manual/update-toc.py /tmp/a.docx 'docs/manual/word/管理者用 使い方ガイド.docx'
```

ご記入シートは、作ったあとに `scripts/manual/fix-entry-sheet.py` で表紙を外して整えます。

**Word のファイルを直接直さないでください。** 元は同じフォルダの `.md` で、Word 版はそこから作ります。直接直しても、次に作り直したときに消えます。

## 画面の画像（`images/` フォルダ）

説明書の画面の画像は `images/` に置きます。`M` で始まるものは社員向け、`A` で始まるものは管理者向けです。

- 見本の会社（株式会社サンプル）の画面を、**スマホの幅**で撮ります。名前・メールアドレス・住所・電話番号・店舗名は、撮る前に画面の上で架空のものに置き換えます。**実在の会社や人の情報が写った画像を置かないでください。**
- 押す場所・見る場所に**赤い枠と番号**を付け、Markdown では次の形で、画像の下に番号と同じ順の説明を書きます（Word 版では左に画像・右に説明が並びます）。

  ```
  <!-- shot -->
  ![画面の名前](images/A19_approvals.jpg)

  1. 赤枠 1 の説明
  2. 赤枠 2 の説明
  <!-- /shot -->
  ```
- 画面の文言やボタンの位置を変えたら、その画面の画像も撮り直してください。

## 書くときの決まり

この説明書は**共通コードベースの一部**です。2 社目以降にもそのまま渡します。

- **会社名・公式アカウント名・URL など、会社ごとに違う値を書かない。**
  「会社設定で決めた値」として説明する（`CLAUDE.md` 2-1 と同じ考え方）。
- 会社設定で無効にできる機能（実績・給与明細・LINE）は、章の頭に「使っている会社だけ」と書く。
- ボタン名・項目名・メッセージは、**画面の表記と一字一句そろえる**。
  利用者は画面の文字で説明書を探すため。表記は `src/app` の画面から取る。
- 専門用語を使うときは、その場で意味を書く。「なぜそうなっているか」を添える。
- **導入先に渡す 3 つには、構築の用語（環境変数・Webhook・API・SQL・各サービスの内部の名前など）を書かない。**
  構築の作業が要る場面は「導入のときの作業」として、`setup-guide.md` の側に書く。
- 画面に無い機能や、まだ直していない不具合は「現在の制限」と明記して、当面の回避方法を書く。

## 機能を変えたら

画面の文言・手順・権限・既定値を変えたときは、**同じコミットでこの説明書も直してください。**
特に次の値は説明書に数字で書いてあるので、変えたら検索して直します。

| 値 | 場所 |
|---|---|
| 領収書の画質（200dpi）・ファイルの上限（25MB） | `src/modules/files/domain/image-requirements.ts` / `src/modules/files/inspect.ts` |
| 領収書の入力期限の既定（37 日） | `src/modules/organizations/settings.ts` |
| 実績を本人があとから登録できる日数（3 日） | `app.performance_submit_window_days()`（`018_performance.sql`） |
| LINE の連携コードの有効時間（10 分）・月の上限の既定（200） | `026_line.sql` / `settings.ts` |
| LINE 公式アカウントの料金 | `docs/deployment.md` 7-4-1（LINE の料金改定に合わせて両方直す） |
