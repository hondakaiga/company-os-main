import { describe, expect, it } from 'vitest'

import {
  calcEffectiveDpi,
  checkInputPeriod,
  checkScannerRequirements,
  describeInputPeriod,
  describeViolation,
  isPaperSizeKey,
  PAPER_SIZES,
  requiredPixels,
  SCANNER_MIN_DPI,
  type ImageSpec,
} from '@/modules/files/domain/image-requirements'

/** 正しく撮影された画像の雛形。 */
function image(overrides: Partial<ImageSpec> = {}): ImageSpec {
  return {
    widthPx: 2480,
    heightPx: 3508, // 一般に「A4 300dpi」と呼ばれる画素数
    channels: 3,
    colorSpace: 'srgb',
    bitsPerChannel: 8,
    hasChroma: true,
    ...overrides,
  }
}

describe('requiredPixels: 書類サイズごとの最低画素数', () => {
  it('A4 は 1654×2339px（200dpi 相当）', () => {
    expect(requiredPixels('a4')).toEqual({ width: 1654, height: 2339 })
  })

  it('小さい書類ほど必要な画素数は少ない', () => {
    const a4 = requiredPixels('a4')
    const card = requiredPixels('business_card')

    expect(card.width).toBeLessThan(a4.width)
    expect(card.height).toBeLessThan(a4.height)
  })

  it('すべての書類サイズで妥当な値を返す', () => {
    for (const key of Object.keys(PAPER_SIZES)) {
      if (!isPaperSizeKey(key)) throw new Error('unreachable')
      const required = requiredPixels(key)
      expect(required.width).toBeGreaterThan(0)
      expect(required.height).toBeGreaterThanOrEqual(required.width)
    }
  })
})

describe('calcEffectiveDpi', () => {
  it('「A4 300dpi」の標準画素数を正しく換算する', () => {
    // 210mm / 25.4 * 300 = 2480.3px なので、慣用の 2480px は厳密には 299dpi。
    // 切り捨てで 299 になるのが正しい挙動（要件の 200dpi は十分に満たす）。
    expect(calcEffectiveDpi(image(), 'a4')).toBe(299)
  })

  it('向きが違っても同じ判定になる（横向きに撮っても同じ書類）', () => {
    const portrait = calcEffectiveDpi(image({ widthPx: 2480, heightPx: 3508 }), 'a4')
    const landscape = calcEffectiveDpi(image({ widthPx: 3508, heightPx: 2480 }), 'a4')

    expect(landscape).toBe(portrait)
  })

  it('厳しいほうの辺で判定する', () => {
    // 長辺は十分だが短辺が足りない画像
    const spec = image({ widthPx: 800, heightPx: 3508 })
    expect(calcEffectiveDpi(spec, 'a4')).toBeLessThan(SCANNER_MIN_DPI)
  })

  it('同じ画素数でも書類が小さければ高解像度と判定する', () => {
    const spec = image({ widthPx: 1000, heightPx: 1400 })

    expect(calcEffectiveDpi(spec, 'a4')).toBeLessThan(SCANNER_MIN_DPI)
    expect(calcEffectiveDpi(spec, 'business_card')).toBeGreaterThan(SCANNER_MIN_DPI)
  })
})

describe('checkScannerRequirements', () => {
  it('要件を満たす画像を受け入れる', () => {
    const result = checkScannerRequirements({ image: image(), paperSize: 'a4' })

    expect(result.ok).toBe(true)
    expect(result.violations).toEqual([])
    expect(result.effectiveDpi).toBe(299)
  })

  it('ちょうど 200dpi は受け入れる（境界値）', () => {
    const required = requiredPixels('a4')
    const result = checkScannerRequirements({
      image: image({ widthPx: required.width, heightPx: required.height }),
      paperSize: 'a4',
    })

    expect(result.effectiveDpi).toBeGreaterThanOrEqual(SCANNER_MIN_DPI)
    expect(result.ok).toBe(true)
  })

  it('1px でも足りなければ拒否する（境界値）', () => {
    const required = requiredPixels('a4')
    const result = checkScannerRequirements({
      image: image({ widthPx: required.width - 1, heightPx: required.height }),
      paperSize: 'a4',
    })

    expect(result.ok).toBe(false)
    expect(result.violations[0]?.code).toBe('resolution_too_low')
  })

  it('解像度不足を拒否する', () => {
    const result = checkScannerRequirements({
      image: image({ widthPx: 1200, heightPx: 1600 }),
      paperSize: 'a4',
    })

    expect(result.ok).toBe(false)
    expect(result.violations.map((v) => v.code)).toContain('resolution_too_low')
  })

  it('グレースケール画像を拒否する', () => {
    const result = checkScannerRequirements({
      image: image({ channels: 1, colorSpace: 'b-w' }),
      paperSize: 'a4',
    })

    expect(result.ok).toBe(false)
    expect(result.violations.map((v) => v.code)).toContain('not_color')
  })

  it('色空間が grey の画像を拒否する', () => {
    const result = checkScannerRequirements({
      image: image({ channels: 1, colorSpace: 'grey' }),
      paperSize: 'a4',
    })

    expect(result.violations.map((v) => v.code)).toContain('not_color')
  })

  it('中身がほぼ白黒でも、わずかでも色差があれば受け入れる', () => {
    // 黒インクのレシートをカラーで撮ると見た目はほぼ白黒になるが、
    // 紙の色味・照明・センサーノイズにより必ず色差が残る。これは適合。
    const result = checkScannerRequirements({
      image: image({ channels: 3, colorSpace: 'srgb', hasChroma: true }),
      paperSize: 'a4',
    })

    expect(result.ok).toBe(true)
  })

  it('3 チャンネルでも色差がまったく無ければ拒否する', () => {
    // グレースケール化した画像は 3 チャンネルのまま保存されることが多い。
    // 形式だけを見ていると通ってしまうため、色差も判定する。
    const result = checkScannerRequirements({
      image: image({ channels: 3, colorSpace: 'srgb', hasChroma: false }),
      paperSize: 'a4',
    })

    expect(result.ok).toBe(false)
    expect(result.violations.map((v) => v.code)).toContain('no_chroma')
  })

  it('色差が判定できない場合は拒否しない', () => {
    expect(checkScannerRequirements({ image: image({ hasChroma: null }), paperSize: 'a4' }).ok).toBe(true)
  })

  it('RGBA（4 チャンネル）も受け入れる', () => {
    expect(checkScannerRequirements({ image: image({ channels: 4 }), paperSize: 'a4' }).ok).toBe(true)
  })

  it('階調不足を拒否する', () => {
    const result = checkScannerRequirements({
      image: image({ bitsPerChannel: 4 }),
      paperSize: 'a4',
    })

    expect(result.violations.map((v) => v.code)).toContain('insufficient_depth')
  })

  it('サイズが 0 の画像を拒否する', () => {
    const result = checkScannerRequirements({ image: image({ widthPx: 0 }), paperSize: 'a4' })

    expect(result.ok).toBe(false)
    expect(result.violations[0]?.code).toBe('invalid_dimensions')
  })

  it('複数の違反をまとめて返す（撮り直しが 1 回で済む）', () => {
    const result = checkScannerRequirements({
      image: image({ widthPx: 400, heightPx: 600, channels: 1, colorSpace: 'b-w' }),
      paperSize: 'a4',
    })

    expect(result.violations.map((v) => v.code)).toEqual(['resolution_too_low', 'not_color'])
  })

  it('レシートサイズなら小さい画像でも通る', () => {
    const spec = image({ widthPx: 700, heightPx: 1700 })

    expect(checkScannerRequirements({ image: spec, paperSize: 'a4' }).ok).toBe(false)
    expect(checkScannerRequirements({ image: spec, paperSize: 'receipt' }).ok).toBe(true)
  })
})

describe('describeViolation: 利用者が次に何をすればよいか分かる', () => {
  it('解像度不足には必要な画素数と対処方法を含める', () => {
    const result = checkScannerRequirements({
      image: image({ widthPx: 1000, heightPx: 1400 }),
      paperSize: 'a4',
    })

    const message = describeViolation(result.violations[0]!, 'a4')

    expect(message).toContain('1654')
    expect(message).toContain('2339')
    expect(message).toContain('書類スキャン')
  })

  it('カラーでない場合は撮り直しを促す', () => {
    const result = checkScannerRequirements({
      image: image({ channels: 1, colorSpace: 'b-w' }),
      paperSize: 'a4',
    })

    expect(describeViolation(result.violations[0]!, 'a4')).toContain('カラー')
  })
})

describe('checkInputPeriod: 入力期間の制限', () => {
  const submitted = { year: 2026, month: 9, day: 6 }

  it('期限内なら警告しない', () => {
    const result = checkInputPeriod({ year: 2026, month: 9, day: 1 }, submitted, 37)

    expect(result.elapsedDays).toBe(5)
    expect(result.exceeded).toBe(false)
    expect(describeInputPeriod(result)).toBeNull()
  })

  it('ちょうど上限は超過にしない（境界値）', () => {
    const result = checkInputPeriod({ year: 2026, month: 7, day: 31 }, submitted, 37)

    expect(result.elapsedDays).toBe(37)
    expect(result.exceeded).toBe(false)
  })

  it('1 日超えたら警告する（境界値）', () => {
    const result = checkInputPeriod({ year: 2026, month: 7, day: 30 }, submitted, 37)

    expect(result.elapsedDays).toBe(38)
    expect(result.exceeded).toBe(true)
    expect(describeInputPeriod(result)).toContain('38 日')
  })

  it('使用日が不明なら判定しない', () => {
    const result = checkInputPeriod(null, submitted, 37)

    expect(result.elapsedDays).toBeNull()
    expect(result.exceeded).toBe(false)
  })

  it('月またぎ・年またぎを正しく数える', () => {
    expect(checkInputPeriod({ year: 2025, month: 12, day: 31 }, { year: 2026, month: 1, day: 1 }, 37).elapsedDays).toBe(1)
    expect(checkInputPeriod({ year: 2028, month: 2, day: 28 }, { year: 2028, month: 3, day: 1 }, 37).elapsedDays).toBe(2)
  })

  it('上限日数は会社設定で変えられる', () => {
    const usedOn = { year: 2026, month: 8, day: 25 }

    expect(checkInputPeriod(usedOn, submitted, 7).exceeded).toBe(true)
    expect(checkInputPeriod(usedOn, submitted, 60).exceeded).toBe(false)
  })
})
