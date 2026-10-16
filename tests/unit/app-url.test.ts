import { describe, expect, it } from 'vitest'

import { resolveAppUrl } from '@/modules/shared/domain/app-url'

describe('resolveAppUrl', () => {
  it('明示した値を優先し、末尾の / を取る', () => {
    expect(resolveAppUrl({ NEXT_PUBLIC_APP_URL: 'https://a.example/', VERCEL_PROJECT_PRODUCTION_URL: 'b.vercel.app' })).toBe(
      'https://a.example',
    )
  })
  it('無ければ Vercel の本番 URL を使う', () => {
    expect(resolveAppUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'b.vercel.app' })).toBe('https://b.vercel.app')
  })
  it('どちらも無ければ null', () => {
    expect(resolveAppUrl({ NEXT_PUBLIC_APP_URL: ' ' })).toBeNull()
  })
})
