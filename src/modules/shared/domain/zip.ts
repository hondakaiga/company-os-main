/**
 * ZIP ファイルを作る（純粋関数・圧縮なし）。ADR 0018。
 *
 * 【なぜ自前か】
 *   入れるのは PDF だけで、PDF はすでに圧縮されている。圧縮しない「格納」形式なら
 *   CRC-32 と見出しを並べるだけで作れ、依存を増やさずに済む。
 *
 * 【日本語のファイル名】
 *   汎用目的フラグの bit 11（UTF-8）を立てる。macOS の「アーカイブユーティリティ」と
 *   Windows 10 以降のエクスプローラーは、これで日本語名を正しく出す。
 */

export interface ZipEntry {
  /** ZIP の中のパス（'2026/2026-09_給与明細.pdf' のように / 区切り） */
  name: string
  bytes: Uint8Array
  /** 更新日時（ZIP の中の表示用）。省略時は 2000-01-01 */
  date?: Date
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear())
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/** 同じ名前が並んだら「名前 (2).pdf」のように番号を付けて重ならないようにする。 */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1
    seen.set(name, count)
    if (count === 1) return name
    const dot = name.lastIndexOf('.')
    return dot > 0 ? `${name.slice(0, dot)} (${count})${name.slice(dot)}` : `${name} (${count})`
  })
}

export function buildZip(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder()
  const names = uniqueNames(entries.map((entry) => entry.name))
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0

  entries.forEach((entry, index) => {
    const name = encoder.encode(names[index]!)
    const crc = crc32(entry.bytes)
    const size = entry.bytes.length
    const stamp = dosDateTime(entry.date ?? new Date(2000, 0, 1))

    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // 展開に必要なバージョン
    lv.setUint16(6, 0x0800, true) // UTF-8 のファイル名
    lv.setUint16(8, 0, true) // 格納（圧縮なし）
    lv.setUint16(10, stamp.time, true)
    lv.setUint16(12, stamp.date, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, size, true)
    lv.setUint32(22, size, true)
    lv.setUint16(26, name.length, true)
    lv.setUint16(28, 0, true)
    local.set(name, 30)

    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, stamp.time, true)
    cv.setUint16(14, stamp.date, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, size, true)
    cv.setUint32(24, size, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true)
    central.set(name, 46)

    locals.push(local, entry.bytes)
    centrals.push(central)
    offset += local.length + size
  })

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const out = new Uint8Array(offset + centralSize + end.length)
  let position = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, position)
    position += part.length
  }
  return out
}
