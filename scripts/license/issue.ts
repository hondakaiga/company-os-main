#!/usr/bin/env tsx
/**
 * 有料オプションの鍵を発行する（ADR 0030）。提供する側の Mac で使う。
 *
 *   npm run license:issue -- --org <organizations.id> --feature custom_roles [--note "Vertex 役職"]
 *
 * 鍵と、その会社の Supabase の SQL Editor に貼る SQL を表示する（鍵は秘密の情報ではない）。
 * 会社の番号は、その会社の SQL Editor で `select id, name from public.organizations;` を流して確かめる。
 */
import { createPublicKey } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { LICENSE_FEATURES, isLicenseFeature, issueLicense, verifyLicense, type LicenseFeature } from '../../src/lib/license/license'
import { LICENSE_PUBLIC_KEY_PEM } from '../../src/lib/license/public-key'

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

const file = join(process.cwd(), '.license', 'license-signing-key.pem')
if (!existsSync(file)) {
  console.error(`署名用の秘密の鍵がありません: ${file}（npm run license:keygen で作ります）`)
  process.exit(2)
}
const privatePem = readFileSync(file, 'utf8')

// 手元の秘密の鍵と、アプリに入っている公開用の鍵が組になっているかを先に確かめる
createPublicKey(LICENSE_PUBLIC_KEY_PEM)

const issued = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
const key = issueLicense(
  { v: 1, org: org.toLowerCase(), features: features as LicenseFeature[], issued, ...(note ? { note } : {}) },
  privatePem,
)
if (verifyLicense(key, org, LICENSE_PUBLIC_KEY_PEM) === null) {
  console.error('発行した鍵が、アプリの公開用の鍵で通りません。秘密の鍵と public-key.ts が組になっていません。')
  process.exit(1)
}

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`
console.log('鍵:')
console.log(key)
console.log('\nその会社の Supabase の SQL Editor に貼る SQL:')
console.log(`insert into public.organization_licenses (organization_id, license_key, features, note)
values (${quote(org.toLowerCase())}, ${quote(key)}, array[${features.map(quote).join(', ')}]::text[], ${note ? quote(note) : 'null'});`)
