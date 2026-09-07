/**
 * アップロードされたファイルの中身を調べる。
 *
 * 【拡張子やブラウザの申告を信用しない】
 *   MIME タイプはクライアントが自由に名乗れる。
 *   .jpg という名前の実行ファイルを受け取らないよう、
 *   実際のバイト列から形式を判定する。
 */

import 'server-only'

import sharp from 'sharp'

import type { ImageSpec } from './domain/image-requirements'

/** 受け入れるファイル種別。 */
export type FileKind = 'image' | 'pdf'

export interface InspectedFile {
  kind: FileKind
  /** 実体から判定した MIME タイプ。クライアントの申告ではない。 */
  mimeType: string
  sizeBytes: number
  sha256: string
  /** 画像の場合のみ。PDF では null。 */
  image: ImageSpec | null
  /** EXIF から取り出した撮影日時。取得できなければ null。 */
  capturedAt: Date | null
}

export type InspectResult =
  | { ok: true; file: InspectedFile }
  | { ok: false; message: string }

/** 受け入れる画像形式。HEIC はブラウザ側で変換されることが多いため含めない。 */
const ACCEPTED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'tiff'])

/** アップロードの上限。スマホの高解像度写真を通すため大きめに取る。 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

function isPdf(bytes: Uint8Array): boolean {
  // %PDF-
  return (
    bytes.length > 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  )
}

/**
 * 色差を含むかを調べる。
 *
 * 全画素が厳密に R=G=B なら false（白黒撮影、または彩度を落とした画像）。
 *
 * 【縮小してから調べる理由】
 *   全画素を走査すると高解像度の写真で時間がかかる。
 *   ただし縮小は補間を伴うため、色差のある画像が無色になることはない
 *   （灰色どうしを混ぜても灰色にしかならないが、色のある画素は色を残す）。
 *   したがって「色差あり」の見逃しは起きない方向に倒れる。
 */
async function detectChroma(bytes: Uint8Array): Promise<boolean> {
  const { data, info } = await sharp(bytes)
    .removeAlpha()
    .resize(64, 64, { fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true })

  if (info.channels < 3) return false

  for (let i = 0; i + 2 < data.length; i += info.channels) {
    if (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2]) return true
  }

  return false
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * EXIF の撮影日時を取り出す。
 *
 * 形式は "YYYY:MM:DD HH:MM:SS"（EXIF 独自）。タイムゾーンを持たないため、
 * 「いつ撮ったか」の記録用にのみ使い、期限判定には使わない。
 */
function parseExifDate(exif: Buffer | undefined): Date | null {
  if (!exif) return null

  const text = exif.toString('latin1')
  const match = /(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text)
  if (!match) return null

  const [, year, month, day, hour, minute, second] = match
  const parsed = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  )

  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export async function inspectFile(bytes: Uint8Array): Promise<InspectResult> {
  if (bytes.length === 0) return { ok: false, message: 'ファイルが空です。' }

  if (bytes.length > MAX_UPLOAD_BYTES) {
    const limitMb = Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)
    return { ok: false, message: `ファイルサイズが上限（${limitMb}MB）を超えています。` }
  }

  const sha256 = await sha256Hex(bytes)

  // PDF は電子取引データとして受け取ることが多い。
  // メールで受領した PDF 請求書には解像度要件が適用されないため、画像検査はしない。
  if (isPdf(bytes)) {
    return {
      ok: true,
      file: {
        kind: 'pdf',
        mimeType: 'application/pdf',
        sizeBytes: bytes.length,
        sha256,
        image: null,
        capturedAt: null,
      },
    }
  }

  try {
    const metadata = await sharp(bytes).metadata()

    if (metadata.format === undefined || !ACCEPTED_IMAGE_FORMATS.has(metadata.format)) {
      return {
        ok: false,
        message:
          '対応していないファイル形式です。JPEG・PNG・WebP・TIFF の画像、または PDF をアップロードしてください。',
      }
    }

    if (metadata.width === undefined || metadata.height === undefined) {
      return { ok: false, message: '画像のサイズを読み取れませんでした。' }
    }

    // 形式が 3 チャンネルでも、中身に色差が無ければ白黒撮影とみなす
    const hasChroma = (metadata.channels ?? 0) >= 3 ? await detectChroma(bytes) : false

    return {
      ok: true,
      file: {
        kind: 'image',
        mimeType: `image/${metadata.format}`,
        sizeBytes: bytes.length,
        sha256,
        image: {
          widthPx: metadata.width,
          heightPx: metadata.height,
          channels: metadata.channels ?? 0,
          colorSpace: metadata.space ?? null,
          // sharp の depth は 'uchar'（8bit）/ 'ushort'（16bit）などを返す
          bitsPerChannel: metadata.depth === 'uchar' ? 8 : metadata.depth === 'ushort' ? 16 : 0,
          hasChroma,
        },
        capturedAt: parseExifDate(metadata.exif),
      },
    }
  } catch {
    return {
      ok: false,
      message: 'ファイルを読み取れませんでした。画像または PDF をアップロードしてください。',
    }
  }
}

/**
 * 一覧表示用のサムネイルを作る。
 *
 * 【原本は縮小しない】
 *   原本を縮小すると解像度要件を割る。サムネイルは必ず別ファイルとして保存し、
 *   原本はアップロードされたバイト列をそのまま保存する。
 */
export async function createThumbnail(bytes: Uint8Array, maxSide = 600): Promise<Buffer> {
  return sharp(bytes)
    .rotate() // EXIF の向きを反映する
    .resize(maxSide, maxSide, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer()
}
