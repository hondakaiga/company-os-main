# 法令値ファイル（payroll-rules-pack.json）

給与の料率・税額表の「新しい年度の分」を、各社のアプリへ届けるための公開ファイルです（ADR 0042）。
各社のアプリは毎日このファイルを取りに行き、検べてから表に足します。会社の担当者の操作は要りません。

- **このリポジトリは公開です。** このフォルダに、会社のデータや秘密情報を絶対に置かないでください。
- 置くのは公開されている法令・告示・協会けんぽの値だけです。
- 形は `src/modules/payroll/domain/rules-pack.ts` の `rulesPackSchema` で決まります。外れると、各社のアプリはファイル全体を使いません。
- 上限なしの行（コードでは `Infinity`）は、JSON では文字列 `"Infinity"` と書きます。
- 公開の手順は `docs/operations.md` の 3-10 を見てください。公開する前に、必ず `npm run check:rules-pack` を通します。

## 新しい種類の控除を足すとき

`tables.EXTRA_DEDUCTION_RULES` に 1 行足します（形と手順は `docs/decisions/0043-extra-statutory-deductions.md`）。
「率 × 標準の額（または総額）」で表せない控除は、コードの変更が要ります。
