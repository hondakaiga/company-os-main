# 2社目 構築リハーサルの記録（2026-09-18〜20）

構築説明書・運用説明書に反映するための記録。
環境: GitHub `hondakaiga/company-os` / Supabase `beta-kogyo`（東京, ref ntoawwwbprkvxewkgpii）/
Vercel `honda-kaiga/beta-kogyo`（https://beta-kogyo.vercel.app）/ Google Cloud `beta-kogyo-login`

## 結果

| 確認項目 | 結果 |
|---|---|
| DB 構築（all-migrations.sql） | テーブル 25・RLS ポリシー 55・RLS 漏れなし・保管場所非公開 |
| 会社登録（create-organization.sql） | ベータ工業株式会社 / 勘定科目 12・支払サイト 5・承認フロー 1 |
| ビルド後の公開キー | URL・公開キーが埋め込まれ、秘密キーは漏れていない |
| Google ログイン | オーナー（hondakaiga@gmail.com）でログイン成功 |
| 空欄のまま会社設定を保存（014 の修正） | 成功 |
| 監査ログ（秘密キーの確認） | 記録された |

**コードの修正はゼロ。** 完成条件「2社目を設定だけで追加できる」を実環境で確認。

## 説明書に必ず書くこと（実際に詰まった箇所）

1. **秘密キーの伏せ字コピー**
   Supabase の画面で `sb_secret_60dxn••••` の文字を選択してコピーすると、伏せ字の「•」がそのまま入る。
   画面・ログインは正常に動くので気付けない。Vercel のログに
   `Cannot convert argument to a ByteString ... value of 8226` と出る（8226 = •）。
   → 目のアイコンで表示してからコピー。貼り付け後に Vercel の目のアイコンで `•` が無いことを確認。
2. **Claude アプリ内ブラウザではコピーボタンが効かない**（`Unable to copy to clipboard`）。
   秘密キーのコピーは普段使いの Chrome / Safari で行うのが確実。
3. **確認は必ず「監査ログが記録されるか」で行う。** 会社設定を 1 回保存 →
   SQL Editor で `select * from audit_logs` が 1 行以上あれば秘密キーは正しい。
4. **Vercel の環境変数追加画面は、既定で Production だけにチェックが入る。**
   Preview / Development にもチェックを入れる。
5. **GitHub と Vercel の接続時、GitHub がメールで本人確認コードを送る。** 古いコードは使えない。
6. **Google Cloud は初回に利用規約への同意が 2 回ある**（Cloud 本体・API ユーザーデータポリシー）。
   上部の「無料で利用開始」はカード登録に進むので押さない。
7. **個人 Gmail では OAuth の対象に「内部」を選べない。** 「外部」＋テストユーザー登録で動く。
   顧客が Google Workspace なら「内部」を選ぶ。
8. **テストユーザーの追加はメールアドレス入力後に Enter でチップ化してから保存。**
9. **Supabase の Redirect URL は `https://<ドメイン>/auth/callback`。**
10. **本番デプロイは顧客自身がボタンを押す。** 初回は Deployments → … → Create Deployment →
    `main` → 「Deploy to Production」。
11. **秘密キーの写ったスクリーンショットを送らない。**

## 構築者側の自動化で有効だったこと

- SQL の貼り付けはクリップボードを使わず、GitHub の raw URL（署名付き）から
  SQL Editor に直接読み込めた（10 万文字でも一瞬）。
- Vercel のプロジェクト作成と環境変数は API で一括登録でき、型（Config / Sensitive）の誤りを防げた。
