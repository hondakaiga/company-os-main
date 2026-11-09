/**
 * 有料オプションの鍵（ADR 0030）。
 *
 * 鍵の形: `RKY1.<内容>.<署名>`
 *   内容 … JSON を base64url にしたもの（{ v, org, features, issued, note? }）
 *   署名 … `RKY1.<内容>` を Ed25519 で署名し、base64url にしたもの
 *
 * 【会社の番号に結び付ける理由】
 *   鍵は秘密の情報ではない（DB に入れ、メンバーが読める）。番号を入れずに作ると、
 *   ある会社の鍵を別の会社の DB に写すだけで有料機能が使えてしまう。
 *
 * ここは I/O をしない（鍵の文字列と公開用の鍵を受け取って確かめるだけ）。
 */

import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

import { z } from 'zod'

/**
 * 鍵で開ける機能。足すときはここと ADR 0030 に書く。
 * custom_roles は 046 から何も開けない（役職はどの会社でも使える標準の機能になった。ADR 0032）。
 * 発行済みの鍵と DB の行（features の検査）を読めるように名前だけ残している。
 */
export const LICENSE_FEATURES = ['custom_roles'] as const
export type LicenseFeature = (typeof LICENSE_FEATURES)[number]

/** 画面に出す機能の名前 */
export const LICENSE_FEATURE_LABELS: Record<LicenseFeature, string> = {
  custom_roles: '役職を自由に作る',
}

export function isLicenseFeature(value: unknown): value is LicenseFeature {
  return typeof value === 'string' && (LICENSE_FEATURES as readonly string[]).includes(value)
}

const PREFIX = 'RKY1'

const payloadSchema = z.object({
  v: z.literal(1),
  org: z.string().uuid(),
  features: z.array(z.string()).min(1),
  issued: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().max(200).optional(),
})

export interface LicensePayload {
  v: 1
  org: string
  features: LicenseFeature[]
  issued: string
  note?: string
}

function toBase64Url(bytes: Buffer): string {
  return bytes.toString('base64url')
}

function fromBase64Url(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  return Buffer.from(text, 'base64url')
}

/** 鍵を作る（提供する側の Mac でだけ使う。秘密の鍵は PEM で受け取る）。 */
export function issueLicense(payload: LicensePayload, privateKeyPem: string): string {
  const parsed = payloadSchema.parse(payload)
  for (const feature of parsed.features) {
    if (!isLicenseFeature(feature)) throw new Error(`知らない機能です: ${feature}`)
  }
  const body = toBase64Url(Buffer.from(JSON.stringify(parsed), 'utf8'))
  const signed = `${PREFIX}.${body}`
  const signature = sign(null, Buffer.from(signed, 'utf8'), createPrivateKey(privateKeyPem))
  return `${signed}.${toBase64Url(signature)}`
}

/**
 * 鍵を確かめる。署名が正しく、会社の番号が一致したときだけ内容を返す。
 * 形が崩れている・署名が違う・別の会社の鍵 … どれも null（理由は返さない。画面に出さないため）。
 * 知らない機能の名前は落とす（新しいアプリで発行した鍵を古いアプリで読んでも壊れないように）。
 */
export function verifyLicense(
  key: string,
  organizationId: string,
  publicKeyPem: string,
): LicensePayload | null {
  const parts = key.trim().split('.')
  if (parts.length !== 3) return null
  const [prefix, body, signatureText] = parts as [string, string, string]
  if (prefix !== PREFIX) return null

  const signature = fromBase64Url(signatureText)
  const bodyBytes = fromBase64Url(body)
  if (signature === null || bodyBytes === null) return null

  let ok = false
  try {
    ok = verify(null, Buffer.from(`${prefix}.${body}`, 'utf8'), createPublicKey(publicKeyPem), signature)
  } catch {
    return null
  }
  if (!ok) return null

  let json: unknown
  try {
    json = JSON.parse(bodyBytes.toString('utf8'))
  } catch {
    return null
  }
  const parsed = payloadSchema.safeParse(json)
  if (!parsed.success) return null
  if (parsed.data.org.toLowerCase() !== organizationId.toLowerCase()) return null

  return {
    v: 1,
    org: parsed.data.org,
    features: parsed.data.features.filter(isLicenseFeature),
    issued: parsed.data.issued,
    ...(parsed.data.note === undefined ? {} : { note: parsed.data.note }),
  }
}

export interface StoredLicense {
  licenseKey: string
  revokedAt: string | null
}

/** DB に入っている鍵から、この会社で使える機能を集める（取り消した鍵・通らない鍵は数えない）。 */
export function licensedFeatures(
  stored: readonly StoredLicense[],
  organizationId: string,
  publicKeyPem: string,
): ReadonlySet<LicenseFeature> {
  const features = new Set<LicenseFeature>()
  for (const row of stored) {
    if (row.revokedAt !== null) continue
    const payload = verifyLicense(row.licenseKey, organizationId, publicKeyPem)
    if (payload === null) continue
    for (const feature of payload.features) features.add(feature)
  }
  return features
}
