import { generateKeyPairSync } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { issueLicense, licensedFeatures, verifyLicense } from '@/lib/license/license'
import { LICENSE_PUBLIC_KEY_PEM } from '@/lib/license/public-key'

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER_ORG = '22222222-2222-4222-8222-222222222222'

describe('有料オプションの鍵', () => {
  const { privatePem, publicPem } = keyPair()
  const key = issueLicense(
    { v: 1, org: ORG, features: ['custom_roles'], issued: '2026-11-02', note: 'テスト' },
    privatePem,
  )

  it('発行した鍵は、その会社では通る', () => {
    const payload = verifyLicense(key, ORG, publicPem)
    expect(payload?.features).toEqual(['custom_roles'])
    expect(payload?.note).toBe('テスト')
  })

  it('別の会社の DB に写しても通らない', () => {
    expect(verifyLicense(key, OTHER_ORG, publicPem)).toBeNull()
  })

  it('内容を書き換えると通らない（機能や会社の番号を足しても）', () => {
    const [prefix, , signature] = key.split('.')
    const forged = Buffer.from(
      JSON.stringify({ v: 1, org: OTHER_ORG, features: ['custom_roles'], issued: '2026-11-02' }),
    ).toString('base64url')
    expect(verifyLicense(`${prefix}.${forged}.${signature}`, OTHER_ORG, publicPem)).toBeNull()
  })

  it('別の秘密の鍵で作った鍵は通らない', () => {
    const other = keyPair()
    const fake = issueLicense(
      { v: 1, org: ORG, features: ['custom_roles'], issued: '2026-11-02' },
      other.privatePem,
    )
    expect(verifyLicense(fake, ORG, publicPem)).toBeNull()
  })

  it('形の崩れた文字列は通らない（例外にしない）', () => {
    for (const text of ['', 'RKY1', 'RKY1..', 'XXX1.a.b', `${key}x`, 'RKY1.!!.??']) {
      expect(verifyLicense(text, ORG, publicPem)).toBeNull()
    }
  })

  it('取り消した鍵は数えない', () => {
    expect([...licensedFeatures([{ licenseKey: key, revokedAt: null }], ORG, publicPem)]).toEqual([
      'custom_roles',
    ])
    expect(licensedFeatures([{ licenseKey: key, revokedAt: '2026-11-03T00:00:00Z' }], ORG, publicPem).size).toBe(0)
  })

  it('知らない機能の名前は発行できない', () => {
    expect(() =>
      issueLicense(
        // @ts-expect-error 知らない機能
        { v: 1, org: ORG, features: ['unknown'], issued: '2026-11-02' },
        privatePem,
      ),
    ).toThrow()
  })

  it('アプリに入っている公開用の鍵は Ed25519 の公開鍵として読める', () => {
    // 秘密の鍵は手元に無いので、形だけ確かめる（読めなければ、全社で鍵が通らなくなる）
    expect(LICENSE_PUBLIC_KEY_PEM).toContain('BEGIN PUBLIC KEY')
    expect(verifyLicense(key, ORG, LICENSE_PUBLIC_KEY_PEM)).toBeNull()
  })
})
