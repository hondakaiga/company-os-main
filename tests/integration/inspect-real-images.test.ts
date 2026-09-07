/**
 * 実際の画像ファイルを生成して、検査と要件判定を通す。
 *
 * 【単体テストと分ける理由】
 *   image-requirements.test.ts は「数値を渡したらどう判定するか」を検証する。
 *   このテストは「実ファイルから正しい数値が読み取れるか」を検証する。
 *   sharp のバージョンが上がって metadata の形が変わったら、ここが落ちる。
 *
 * 実行:
 *   npx vitest run tests/integration/inspect-real-images.test.ts
 */

import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import {
  checkScannerRequirements,
  requiredPixels,
} from '@/modules/files/domain/image-requirements'
import { createThumbnail, inspectFile } from '@/modules/files/inspect'

/** カラーの JPEG を作る。 */
async function colorJpeg(width: number, height: number): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 240, g: 235, b: 220 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer()

  return new Uint8Array(buffer)
}

/**
 * 3 チャンネルのまま彩度だけを落とした画像。
 *
 * sharp の grayscale() は色を落とすが、出力は 3 チャンネル sRGB のままになる。
 * 実機でも「白黒設定で撮った JPEG」がこの形になることが多く、
 * メタデータだけを見ていると通ってしまう。
 */
async function desaturatedJpeg(width: number, height: number): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 160, b: 90 } },
  })
    .grayscale()
    .jpeg({ quality: 95 })
    .toBuffer()

  return new Uint8Array(buffer)
}

/** 本当に 1 チャンネルのグレースケール画像（スキャナのグレースケールモード相当）。 */
async function trueGrayscalePng(width: number, height: number): Promise<Uint8Array> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 200, b: 200 } },
  })
    .toColorspace('b-w')
    .png()
    .toBuffer()

  return new Uint8Array(buffer)
}

const A4_300DPI = { width: 2480, height: 3508 }

describe('inspectFile: 実ファイルからの読み取り', () => {
  it('カラー JPEG の仕様を読み取る', async () => {
    const bytes = await colorJpeg(A4_300DPI.width, A4_300DPI.height)
    const result = await inspectFile(bytes)

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.file.kind).toBe('image')
    expect(result.file.mimeType).toBe('image/jpeg')
    expect(result.file.image?.widthPx).toBe(A4_300DPI.width)
    expect(result.file.image?.heightPx).toBe(A4_300DPI.height)
    expect(result.file.image?.channels).toBe(3)
    expect(result.file.image?.bitsPerChannel).toBe(8)
    expect(result.file.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('1 チャンネルのグレースケール画像を検出する', async () => {
    const bytes = await trueGrayscalePng(A4_300DPI.width, A4_300DPI.height)
    const result = await inspectFile(bytes)

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.file.image?.channels).toBe(1)
    expect(result.file.image?.hasChroma).toBe(false)
  })

  it('3 チャンネルのまま彩度を落とした画像も色差なしと検出する', async () => {
    // これがメタデータだけでは見抜けないケース。
    // channels は 3、colorSpace は srgb なので、形式上はカラーに見える。
    const bytes = await desaturatedJpeg(A4_300DPI.width, A4_300DPI.height)
    const result = await inspectFile(bytes)

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.file.image?.channels).toBe(3)
    expect(result.file.image?.colorSpace).toBe('srgb')
    expect(result.file.image?.hasChroma).toBe(false)
  })

  it('カラー画像は色差ありと検出する', async () => {
    const bytes = await colorJpeg(800, 800)
    const result = await inspectFile(bytes)

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.file.image?.hasChroma).toBe(true)
  })

  it('PDF を PDF として判定する（画像検査はしない）', async () => {
    // 最小限の PDF ヘッダを持つバイト列
    const bytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF\n')
    const result = await inspectFile(bytes)

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.file.kind).toBe('pdf')
    expect(result.file.mimeType).toBe('application/pdf')
    expect(result.file.image).toBeNull()
  })

  it('画像でも PDF でもないファイルを拒否する', async () => {
    const bytes = new TextEncoder().encode('#!/bin/sh\nrm -rf /\n')
    const result = await inspectFile(bytes)

    expect(result.ok).toBe(false)
  })

  it('空のファイルを拒否する', async () => {
    const result = await inspectFile(new Uint8Array(0))

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('空')
  })

  it('同じ内容なら同じ sha256 になる', async () => {
    const bytes = await colorJpeg(400, 400)
    const a = await inspectFile(bytes)
    const b = await inspectFile(bytes)

    expect(a.ok && b.ok && a.file.sha256 === b.file.sha256).toBe(true)
  })
})

describe('実ファイルを電子帳簿保存法の要件で判定する', () => {
  it('A4 相当のカラー画像は受け入れられる', async () => {
    const bytes = await colorJpeg(A4_300DPI.width, A4_300DPI.height)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    const check = checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' })

    expect(check.ok).toBe(true)
    expect(check.effectiveDpi).toBeGreaterThanOrEqual(200)
  })

  it('低解像度のカラー画像は拒否される', async () => {
    const bytes = await colorJpeg(1200, 1600)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    const check = checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' })

    expect(check.ok).toBe(false)
    expect(check.violations.map((v) => v.code)).toContain('resolution_too_low')
  })

  it('高解像度でも 1 チャンネルのグレースケールなら拒否される', async () => {
    const bytes = await trueGrayscalePng(A4_300DPI.width, A4_300DPI.height)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    const check = checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' })

    expect(check.ok).toBe(false)
    expect(check.violations.map((v) => v.code)).toContain('not_color')
  })

  it('高解像度・3 チャンネルでも彩度が落ちていれば拒否される', async () => {
    // メタデータだけを見る実装ではここが通ってしまう。
    const bytes = await desaturatedJpeg(A4_300DPI.width, A4_300DPI.height)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    const check = checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' })

    expect(check.ok).toBe(false)
    expect(check.violations.map((v) => v.code)).toContain('no_chroma')
  })

  it('必要画素数ちょうどの画像は受け入れられる（境界値）', async () => {
    const required = requiredPixels('a4')
    const bytes = await colorJpeg(required.width, required.height)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    expect(checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' }).ok).toBe(true)
  })

  it('必要画素数より 1px 小さい画像は拒否される（境界値）', async () => {
    const required = requiredPixels('a4')
    const bytes = await colorJpeg(required.width - 1, required.height)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    expect(checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' }).ok).toBe(false)
  })

  it('レシートサイズなら小さい画像でも受け入れられる', async () => {
    const bytes = await colorJpeg(700, 1700)
    const inspected = await inspectFile(bytes)

    expect(inspected.ok).toBe(true)
    if (!inspected.ok || inspected.file.image === null) return

    expect(checkScannerRequirements({ image: inspected.file.image, paperSize: 'a4' }).ok).toBe(false)
    expect(checkScannerRequirements({ image: inspected.file.image, paperSize: 'receipt' }).ok).toBe(true)
  })
})

describe('createThumbnail: 原本を壊さないこと', () => {
  it('サムネイルは縮小され、原本とは別のバイト列になる', async () => {
    const bytes = await colorJpeg(A4_300DPI.width, A4_300DPI.height)
    const thumbnail = await createThumbnail(bytes)

    const meta = await sharp(thumbnail).metadata()

    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(600)
    expect(thumbnail.byteLength).toBeLessThan(bytes.byteLength)
  })

  it('サムネイルを作っても原本のバイト列は変化しない', async () => {
    const bytes = await colorJpeg(2000, 2000)
    const before = await inspectFile(bytes)

    await createThumbnail(bytes)

    const after = await inspectFile(bytes)

    expect(before.ok && after.ok && before.file.sha256 === after.file.sha256).toBe(true)
  })
})
