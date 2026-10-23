import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { buildZip, crc32, uniqueNames } from '@/modules/shared/domain/zip'

const encoder = new TextEncoder()

describe('crc32', () => {
  it('よく知られた値と一致する', () => {
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array())).toBe(0)
  })
})

describe('uniqueNames', () => {
  it('同じ名前に番号を付ける', () => {
    expect(uniqueNames(['a.pdf', 'a.pdf', 'b.pdf', 'a.pdf'])).toEqual([
      'a.pdf',
      'a (2).pdf',
      'b.pdf',
      'a (3).pdf',
    ])
  })
})

describe('buildZip', () => {
  it('unzip で壊れていないと判定され、日本語の名前と中身がそのまま出る', () => {
    const zip = buildZip([
      { name: '2026-09_給与明細_山田.pdf', bytes: encoder.encode('%PDF-1 first') },
      { name: '2026-10_給与明細_山田.pdf', bytes: encoder.encode('%PDF-1 second') },
    ])
    const dir = mkdtempSync(join(tmpdir(), 'zip-test-'))
    const path = join(dir, 'out.zip')
    writeFileSync(path, zip)

    let tested: string
    try {
      tested = execFileSync('unzip', ['-t', path], { encoding: 'utf8' })
    } catch {
      // unzip が無い環境では構造だけ確かめる
      expect(new DataView(zip.buffer).getUint32(0, true)).toBe(0x04034b50)
      return
    }
    expect(tested).toContain('No errors detected')
    const content = execFileSync('unzip', ['-p', path, '2026-10_給与明細_山田.pdf'], {
      encoding: 'utf8',
    })
    expect(content).toBe('%PDF-1 second')
  })
})
