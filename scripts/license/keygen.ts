#!/usr/bin/env tsx
/**
 * 有料オプションの鍵の「署名用の秘密の鍵」を作る（ADR 0030）。提供する側の Mac で 1 回だけ。
 *
 *   npm run license:keygen
 *
 * - 秘密の鍵は `.license/license-signing-key.pem`（git 管理外。.gitignore 済み）に作る。既にあれば作らない
 * - 表示される公開用の鍵を `src/lib/license/public-key.ts` に入れる
 * - 秘密の鍵は外付けの媒体などに控えておく。失くすと、作り直して全社の鍵を発行し直すことになる
 */
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), '.license')
const file = join(dir, 'license-signing-key.pem')

if (existsSync(file)) {
  console.error(`すでにあります（作り直しません）: ${file}`)
  console.error('作り直すときは、そのファイルを別の場所に移してから実行してください。')
  process.exit(1)
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
mkdirSync(dir, { recursive: true, mode: 0o700 })
writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })

console.log(`署名用の秘密の鍵を作りました: ${file}`)
console.log('次の公開用の鍵を src/lib/license/public-key.ts に入れてください:\n')
console.log(publicKey.export({ type: 'spki', format: 'pem' }).toString())
