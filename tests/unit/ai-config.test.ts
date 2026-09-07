import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resolveExtractionConfig } from '@/modules/ai/receipt-extract'

/**
 * 【AI が未設定でも動くこと】
 *   AI は補助機能。設定していない会社でも経費申請は通常どおり動く必要がある
 *   （要件 9-1 / 8-4 と同じ考え方）。
 *   設定が欠けているときに config が null になることを確認する。
 */
describe('resolveExtractionConfig', () => {
  const KEYS = ['AI_PROVIDER', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_MODEL', 'AI_CONFIDENCE_THRESHOLD']
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  it('何も設定されていなければ null（AI 読取は無効になる）', () => {
    expect(resolveExtractionConfig()).toBeNull()
  })

  it('プロバイダだけでは有効にならない', () => {
    process.env['AI_PROVIDER'] = 'openai'
    expect(resolveExtractionConfig()).toBeNull()
  })

  it('API キーがあってもモデル名が無ければ null', () => {
    // 誤ったモデル名で毎回失敗し続けるより、無効にして手入力にする
    process.env['AI_PROVIDER'] = 'openai'
    process.env['OPENAI_API_KEY'] = 'sk-test'
    expect(resolveExtractionConfig()).toBeNull()
  })

  it('プロバイダに対応しないキーでは有効にならない', () => {
    process.env['AI_PROVIDER'] = 'openai'
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test'
    process.env['AI_MODEL'] = 'some-model'
    expect(resolveExtractionConfig()).toBeNull()
  })

  it('未知のプロバイダ名を拒否する', () => {
    process.env['AI_PROVIDER'] = 'gemini'
    process.env['OPENAI_API_KEY'] = 'sk-test'
    process.env['AI_MODEL'] = 'some-model'
    expect(resolveExtractionConfig()).toBeNull()
  })

  it('3 つ揃えば有効になる', () => {
    process.env['AI_PROVIDER'] = 'anthropic'
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test'
    process.env['AI_MODEL'] = 'some-model'

    const config = resolveExtractionConfig()

    expect(config).not.toBeNull()
    expect(config?.provider).toBe('anthropic')
    expect(config?.confidenceThreshold).toBe(0.85)
  })

  it('閾値を環境変数で変えられ、範囲外は丸める', () => {
    process.env['AI_PROVIDER'] = 'openai'
    process.env['OPENAI_API_KEY'] = 'sk-test'
    process.env['AI_MODEL'] = 'some-model'

    process.env['AI_CONFIDENCE_THRESHOLD'] = '0.6'
    expect(resolveExtractionConfig()?.confidenceThreshold).toBe(0.6)

    process.env['AI_CONFIDENCE_THRESHOLD'] = '2'
    expect(resolveExtractionConfig()?.confidenceThreshold).toBe(1)

    process.env['AI_CONFIDENCE_THRESHOLD'] = 'abc'
    expect(resolveExtractionConfig()?.confidenceThreshold).toBe(0.85)
  })
})
