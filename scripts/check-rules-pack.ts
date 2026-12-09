#!/usr/bin/env tsx
/**
 * 公開する法令値ファイル（rules/payroll-rules-pack.json）の検査。ADR 0042。
 *
 *   npm run check:rules-pack
 *
 * 各社のアプリが取り込むときと同じ検査（parseRulesPack）を通す。ここで落ちるファイルは、公開してはいけない。
 * 形が外れたファイルを公開すると、全社が「新しい値を取り込めない」状態になり、期間が切れた月から計算が止まる。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parseRulesPack } from '../src/modules/payroll/domain/rules-pack'

const path = join(process.cwd(), 'rules', 'payroll-rules-pack.json')

let raw: unknown
try {
  raw = JSON.parse(readFileSync(path, 'utf-8'))
} catch (cause) {
  console.error(`rules/payroll-rules-pack.json を読めません: ${cause instanceof Error ? cause.message : String(cause)}`)
  process.exit(1)
}

const result = parseRulesPack(raw)
if (!result.ok) {
  console.error(result.message)
  process.exit(1)
}

const counts = Object.entries(result.pack.tables)
  .map(([name, rows]) => `${name}: ${rows?.length ?? 0} 行`)
  .join(' / ')
console.log(`法令値ファイルは正しい形です（版 ${result.pack.packVersion}。${counts || '足す表なし'}）`)
