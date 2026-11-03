#!/usr/bin/env tsx
/**
 * 有料オプションの鍵を発行する（ADR 0030）。提供する側の Mac で使う。
 *
 *   npm run license:issue -- --org <organizations.id> --feature custom_roles [--note "Vertex 役職"]
 *
 * 鍵と、その会社の Supabase の SQL Editor に貼る SQL を表示する（鍵は秘密の情報ではない）。
 * 会社の番号は、その会社の SQL Editor で `select id, name from public.organizations;` を流して確かめる。
 * 新しく構築する会社は、構築ツール（npm run setup:company）がご記入シートの「役職の変更」に合わせて自動で入れる。
 */
import { LICENSE_FEATURES, isLicenseFeature, type LicenseFeature } from '../../src/lib/license/license'

import { licenseInsertSql, signLicense } from './sign'

function argValues(name: string): string[] {
  const values: string[] = []
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && args[i + 1] !== undefined) values.push(args[++i]!)
  }
  return values
}

const org = argValues('org')[0] ?? ''
const features = argValues('feature')
const note = argValues('note')[0]

if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(org)) {
  console.error('--org に会社の番号（organizations.id）を入れてください。')
  process.exit(2)
}
if (features.length === 0 || !features.every(isLicenseFeature)) {
  console.error(`--feature には次のどれかを入れてください: ${LICENSE_FEATURES.join(', ')}`)
  process.exit(2)
}

try {
  const key = signLicense(org, features as LicenseFeature[], note)
  console.log('鍵:')
  console.log(key)
  console.log('\nその会社の Supabase の SQL Editor に貼る SQL:')
  console.log(licenseInsertSql(org, key, features as LicenseFeature[], note))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
