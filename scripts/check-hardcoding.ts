#!/usr/bin/env tsx
/**
 * 会社固有の値がコードに混入していないかを検出する。
 *
 * 【これが完成条件の門番】
 *   「2 社目を設定だけで追加できる」ことは、
 *   コードのどこにも特定の会社の値が無いことによって初めて成立する。
 *   人の目視では必ず漏れるので、機械的に検出する。
 *
 *   npm run check:hardcoding
 *
 * 【検出できないもの】
 *   このスクリプトは「見た目が会社固有な文字列」を探すだけで、
 *   意味的なハードコード（例: 特定の会社に都合の良い既定値）は検出できない。
 *   それは CLAUDE.md の 2-2 と、設計レビューで守る。
 */

import { readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'

const ROOT = process.cwd()

/** 走査対象。docs と tests は対象外（説明と検証のために実例を書くため）。 */
const SCAN_DIRS = ['src', 'supabase/migrations', 'scripts']

const SCAN_EXTENSIONS = ['.ts', '.tsx', '.sql', '.mjs']

/** このファイル自身は検出パターンを含むため除外する。 */
const EXCLUDED_FILES = new Set(['scripts/check-hardcoding.ts'])

interface Rule {
  id: string
  pattern: RegExp
  message: string
  /** 例外的に許す行（プレースホルダなど）。 */
  allow?: RegExp
}

const RULES: Rule[] = [
  {
    id: 'registration-number',
    pattern: /T\d{13}/,
    message:
      'インボイスの登録番号らしき文字列があります。'
      + ' organization_settings.invoice_registration_number から読んでください。',
    // 入力欄のプレースホルダと、桁数を説明するコメントは許す
    allow: /placeholder|例:|例）|\/\/|--|\*/,
  },
  {
    id: 'bank-name',
    pattern: /みずほ|三菱UFJ|三井住友|りそな銀行|ゆうちょ銀行|信用金庫|住信SBI/,
    message:
      '金融機関名が直接書かれています。'
      + ' 振込先は public.bank_accounts（請求書には bank_snapshot）から読んでください。',
  },
  {
    id: 'branch-on-organization',
    pattern:
      /\b(?:organizationId|organization_id|orgId|slug|organizationName|organization\.name|organization\.slug)\s*={2,3}\s*['"`]/,
    message:
      '組織を識別して分岐しています。会社ごとの違いは設定値で表現してください。'
      + ' 分岐が必要なら organization_settings に key を足します。',
  },
  {
    id: 'company-suffix',
    pattern: /(?:株式会社|合同会社|有限会社|一般社団法人)[^\s'"`、。）)]/,
    message:
      '具体的な会社名らしき文字列があります。会社名は organizations.name から読んでください。',
    // 入力欄のプレースホルダ・コメント中の例示は許す。
    // 法人格の一覧（受領請求書の発行元を取引先と照合するときに取り除く語）も会社名ではないので許す
    allow: /placeholder|例:|例）|\/\/|^\s*\*|--\s|サンプル|hint=|CORPORATE_WORDS/,
  },
  {
    id: 'hardcoded-tax-round',
    pattern: /taxRound\s*=\s*['"](?:ceil|floor|round)['"]/,
    message:
      '端数処理が直接書かれています。organization_settings.tax_round から読んでください。',
  },
]

/**
 * 設定 key の定義場所を 1 箇所に保つ。
 *
 * settings.ts 以外で organization_settings に新しい key を作れてしまうと、
 * 「設定画面に出ないが動作に影響する値」が生まれる。
 */
const SETTINGS_SCHEMA_FILE = 'src/modules/organizations/settings.ts'

interface Finding {
  file: string
  line: number
  ruleId: string
  message: string
  text: string
}

async function collectFiles(dir: string): Promise<string[]> {
  const absolute = join(ROOT, dir)
  const entries = await readdir(absolute, { withFileTypes: true, recursive: true })

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => SCAN_EXTENSIONS.some((extension) => path.endsWith(extension)))
}

function scan(file: string): Finding[] {
  const relativePath = relative(ROOT, file).replaceAll('\\', '/')
  if (EXCLUDED_FILES.has(relativePath)) return []

  const findings: Finding[] = []
  const lines = readFileSync(file, 'utf8').split('\n')

  for (const [index, line] of lines.entries()) {
    for (const rule of RULES) {
      if (!rule.pattern.test(line)) continue
      if (rule.allow?.test(line) === true) continue

      findings.push({
        file: relativePath,
        line: index + 1,
        ruleId: rule.id,
        message: rule.message,
        text: line.trim().slice(0, 120),
      })
    }
  }

  return findings
}

async function main(): Promise<void> {
  const files = (await Promise.all(SCAN_DIRS.map(collectFiles))).flat()
  const findings = files.flatMap(scan)

  // 設定 key の一覧が settings.ts にあることを確認する
  const settingsSource = readFileSync(join(ROOT, SETTINGS_SCHEMA_FILE), 'utf8')
  const keyCount = (settingsSource.match(/^\s{2}[a-z_]+:\s/gm) ?? []).length

  if (keyCount < 10) {
    console.error(`${SETTINGS_SCHEMA_FILE} の設定 key が少なすぎます（${keyCount} 件）。`)
    console.error('会社固有の値が settings.ts の外に出ている可能性があります。')
    process.exit(1)
  }

  if (findings.length > 0) {
    console.error('会社固有の値がコードに含まれている可能性があります。\n')

    for (const finding of findings) {
      console.error(`  ${finding.file}:${finding.line}  [${finding.ruleId}]`)
      console.error(`    ${finding.text}`)
      console.error(`    → ${finding.message}\n`)
    }

    console.error(`${findings.length} 件検出しました。`)
    console.error('意図的な例外であれば scripts/check-hardcoding.ts の allow に条件を足してください。')
    process.exit(1)
  }

  console.log(`ハードコード検査: 問題なし（${files.length} ファイル / 設定 key ${keyCount} 件）`)
}

main().catch((error: unknown) => {
  console.error('検査に失敗しました:', error)
  process.exit(1)
})
