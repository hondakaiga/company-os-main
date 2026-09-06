# コーディング規約

`CLAUDE.md` が原則、このファイルが具体です。

---

## 1. 層ごとの責務

| 層 | してよいこと | してはいけないこと |
|---|---|---|
| `app/` | 画面、フォーム、Server Action、Route Handler | 税計算などの業務ルール、SQL |
| `modules/*/domain/` | 純粋関数（計算・判定・変換） | DB アクセス、fetch、`Date.now()`、環境変数の参照 |
| `modules/*/repository.ts` | Supabase クエリ | 業務判断、権限判断 |
| `modules/*/actions.ts` | 権限チェック → 検証 → repository → 監査ログ | 計算ロジックの実装（domain を呼ぶ） |
| `lib/` | 外部サービスのクライアント生成、薄いラッパ | 業務判断 |

### ドメイン層が純粋であるべき理由

- 単体テストで全パターンを検証できる
- 会社固有の値を引数でしか受け取れないため、ハードコードが構造的に不可能になる
- 現在時刻や環境に依存しないため、テストが不安定にならない

**現在時刻が必要な場合も引数で受け取ります。**

```ts
// ○
export function isOverdue(dueDate: PlainDate, today: PlainDate): boolean

// ×
export function isOverdue(dueDate: PlainDate): boolean {
  const today = new Date()  // テストが日付に依存して壊れる
}
```

---

## 2. 命名

| 対象 | 規則 | 例 |
|---|---|---|
| ファイル | kebab-case | `due-date.ts`, `parse-items.ts` |
| 関数・変数 | camelCase | `calcInvoiceTotals` |
| 型・インターフェース | PascalCase | `InvoiceTotals` |
| 定数 | UPPER_SNAKE_CASE | `SEQUENCE_DIGITS` |
| DB のテーブル・列 | snake_case（複数形のテーブル） | `invoice_items`, `organization_id` |
| 設定の key | snake_case | `tax_round`, `invoice_number_prefix` |

DB は snake_case、TypeScript は camelCase です。境界（repository 層）で変換します。

---

## 3. 金額の扱い

```ts
// ○ 整数（円単位）で保持し、除算は整数演算
const tax = divideAndRound(base * 10, 100, taxRound)

// × 浮動小数点
const tax = Math.ceil(base * 0.1)
```

- DB は `bigint`、TypeScript は `number`（安全整数の範囲内）
- 除算が必要なときは `modules/shared/domain/integer-math.ts` を使う
- 金額の計算結果は `assertSafeAmount()` で範囲を確認する

---

## 4. 日付の扱い

**業務日付に `Date` を使わないでください。** UTC 換算で 1 日ずれます。

```ts
// ○ 暦日として扱う
import { calcDueDate, type PlainDate } from '@/modules/invoices/domain/due-date'
const due = calcDueDate({ year: 2026, month: 8, day: 27 }, rule)

// × タイムゾーンでずれる
const due = new Date('2026-08-27')
```

`timestamptz` で保持するのは「イベントが起きた時刻」（`sent_at`, `created_at`）だけです。
「取引日」「支払期日」「使用日」は `date` 型・`PlainDate` として扱います。

---

## 5. バリデーション

外部から入ってくる値は必ず Zod で検証します。

| 入力 | 検証場所 |
|---|---|
| フォーム | Server Action の先頭 |
| Webhook のペイロード | Route Handler の先頭（署名検証の後） |
| AI の出力 JSON | `modules/ai/` のパース時 |
| DB の `jsonb` | 読み出し時（`organization_settings` など） |

DB の値も検証します。手で書き換えられている可能性があるためです。
**検証に失敗しても画面全体を落とさず、既定値へフォールバックして警告を出します。**

---

## 6. エラーの扱い

| 種類 | 方法 |
|---|---|
| 想定内（入力ミス・業務ルール違反） | 戻り値で表現（`{ ok: false, errors }`） |
| 想定外（DB 障害・バグ） | 例外を投げる |

```ts
// 想定内: 利用者が直せるもの
export type ParseItemsResult =
  | { ok: true; items: InvoiceLineInput[] }
  | { ok: false; errors: ParseError[] }

// 想定外: プログラムの前提が崩れている
if (!Number.isInteger(unitPrice)) throw new RangeError(...)
```

利用者向けのメッセージは**何をすればよいかがわかる**日本語にします。

```
○ 「単価「1,000円」を整数として読み取れません。カンマを外してください。」
× 「Invalid input」
```

---

## 7. Server Action の型

```ts
export async function approveExpense(input: unknown): Promise<ActionResult> {
  // 1. 認証とメンバーシップ
  const ctx = await requireMember()

  // 2. 権限（RLS だけに頼らない）
  requireRole(ctx, 'admin')

  // 3. 入力検証
  const parsed = approveExpenseSchema.safeParse(input)
  if (!parsed.success) return { ok: false, message: '...' }

  // 4. 業務処理
  const result = await expenseRepository.approve(...)

  // 5. 監査ログ（必ず記録する）
  await recordAudit(ctx, { action: 'expense.approved', ... })

  return { ok: true }
}
```

この 5 ステップの順序を守ってください。特に **2（権限）と 5（監査ログ）を省略しない**こと。

---

## 8. Supabase クライアント

| 用途 | import |
|---|---|
| Client Component | `@/lib/supabase/client` |
| Server Component / Server Action | `@/lib/supabase/server` |
| Webhook / Cron / 精算・送信 | `@/lib/supabase/admin` |

`admin` は `service_role` キーを使い RLS を迂回します。
ESLint の `no-restricted-imports` で、クライアントコンポーネントからの import は
ビルドエラーになります。**この設定を外さないでください。**

---

## 9. テスト

| 対象 | 方法 |
|---|---|
| ドメイン純粋関数 | Vitest（`tests/unit/`） |
| RLS・DB 制約 | psql（`supabase/test-harness/020_assert_rls.sql`） |
| Server Action | 必要に応じて統合テスト |

### 必ずテストを書くもの

- 消費税の計算（端数処理の境界値・値引き・8% と 10% の混在）
- 支払期日（年またぎ・うるう年・存在しない日）
- 請求書番号（連番・年リセット・組織ごとの独立）
- 明細パーサ（品目名のカンマ・全角・エラー行番号）
- RLS（新しいテーブルを追加したら必ず）

### テスト名は日本語で書く

```ts
it('税率ごとに 1 回だけ端数処理する（行ごとの合算にならない）', () => { ... })
```

何を守っているかが読んですぐわかることを優先します。

---

## 10. コメント

**「何をしているか」ではなく「なぜそうしているか」を書きます。**

```ts
// ○ なぜ
// 単一の UPDATE 文なので、同時実行時は行ロックにより番号が重複しない。
// 「最大値を SELECT してから INSERT」する実装は絶対に採用しない。

// × 何を
// last_number に 1 を足す
```

特に以下は必ずコメントを残してください。

- 一見遠回りに見えるが理由がある実装
- 法令要件に由来する制約
- 「こう書きたくなるが、こう書いてはいけない」もの

---

## 11. マイグレーション

- 既存ファイルを**書き換えない**。必ず新しい番号で追加する
- 1 ファイルは 1 つのまとまった変更にする
- 破壊的変更（列の削除・型変更）は、段階を分ける
  1. 新しい列を追加してアプリを両対応にする
  2. データを移行する
  3. 古い列を削除する
- 新しいテーブルには必ず RLS 一式を付ける（`CLAUDE.md` 2-3 のテンプレート）

---

## 12. コミット前

```bash
npm run verify              # 型 + Lint + テスト
bash scripts/verify-db.sh   # DB を変更した場合
```

コミットメッセージは日本語で、**何を変えたかではなく何のために変えたか**を書きます。
