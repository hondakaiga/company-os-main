/**
 * 有料オプションの鍵を、手元の秘密の鍵で作る（ADR 0030）。
 * `npm run license:issue` と構築ツール（`npm run setup:company`）の両方から使う。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { issueLicense, verifyLicense, type LicenseFeature } from '../../src/lib/license/license'
import { LICENSE_PUBLIC_KEY_PEM } from '../../src/lib/license/public-key'

export const SIGNING_KEY_PATH = join(process.cwd(), '.license', 'license-signing-key.pem')

export function hasSigningKey(): boolean {
  return existsSync(SIGNING_KEY_PATH)
}

/** 鍵を作り、アプリの公開用の鍵で通ることまで確かめて返す。 */
export function signLicense(organizationId: string, features: LicenseFeature[], note?: string): string {
  if (!hasSigningKey()) {
    throw new Error(`署名用の秘密の鍵がありません: ${SIGNING_KEY_PATH}（元本のフォルダで npm run license:keygen を 1 回だけ実行します）`)
  }
  const issued = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
  const key = issueLicense(
    { v: 1, org: organizationId.toLowerCase(), features, issued, ...(note ? { note } : {}) },
    readFileSync(SIGNING_KEY_PATH, 'utf8'),
  )
  if (verifyLicense(key, organizationId, LICENSE_PUBLIC_KEY_PEM) === null) {
    throw new Error('作った鍵が、アプリの公開用の鍵で通りません。秘密の鍵と src/lib/license/public-key.ts が組になっていません。')
  }
  return key
}

/** その会社の SQL Editor で流す SQL（鍵は秘密の情報ではない） */
export function licenseInsertSql(organizationId: string, key: string, features: LicenseFeature[], note?: string): string {
  const quote = (text: string) => `'${text.replaceAll("'", "''")}'`
  return `insert into public.organization_licenses (organization_id, license_key, features, note)
values (${quote(organizationId.toLowerCase())}, ${quote(key)}, array[${features.map(quote).join(', ')}]::text[], ${note ? quote(note) : 'null'});`
}
