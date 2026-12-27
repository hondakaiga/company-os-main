import { describe, expect, it } from 'vitest'

import {
  buildPolicyPath,
  formatFileSize,
  isOwnPolicyPath,
  looksLikePdf,
  validatePolicy,
} from '@/modules/policies/domain/policy'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ID = '12345678-1234-4234-8234-123456789012'

const base = { title: '就業規則', description: '', visibility: 'all', viewerIds: [], hasFile: true, isNew: true }

describe('validatePolicy', () => {
  it('名前と PDF は必須（新しく登録するとき）', () => {
    expect(validatePolicy({ ...base, title: ' ', hasFile: false })).toEqual({
      title: '名前を入れてください',
      file: 'PDF を選んでください',
    })
    expect(validatePolicy(base)).toEqual({})
  })
  it('直すときは PDF を選ばなくてよい', () => {
    expect(validatePolicy({ ...base, hasFile: false, isNew: false })).toEqual({})
  })
  it('「選んだ人だけ」は 1 人以上', () => {
    expect(validatePolicy({ ...base, visibility: 'selected' }).viewers).toBe('「選んだ人だけ」のときは、1 人以上選んでください')
    expect(validatePolicy({ ...base, visibility: 'selected', viewerIds: ['m1'] })).toEqual({})
    expect(validatePolicy({ ...base, visibility: 'x' }).viewers).toBe('見られる人を選んでください')
  })
  it('文字数の上限', () => {
    expect(validatePolicy({ ...base, title: 'あ'.repeat(101) }).title).toBe('名前は 100 文字までです')
    expect(validatePolicy({ ...base, description: 'あ'.repeat(501) }).description).toBe('説明は 500 文字までです')
  })
})

describe('保存場所', () => {
  it('会社の ID で始まり、ほかの会社の場所は弾く', () => {
    const path = buildPolicyPath(ORG, ID)
    expect(path).toBe(`${ORG}/${ID}.pdf`)
    expect(isOwnPolicyPath(ORG, path)).toBe(true)
    expect(isOwnPolicyPath(OTHER, path)).toBe(false)
    expect(isOwnPolicyPath(ORG, `${ORG}/../${ID}.pdf`)).toBe(false)
  })
})

describe('looksLikePdf', () => {
  it('先頭が %PDF- のときだけ', () => {
    expect(looksLikePdf(new TextEncoder().encode('%PDF-1.7\n'))).toBe(true)
    expect(looksLikePdf(new TextEncoder().encode('<html>'))).toBe(false)
  })
})

describe('formatFileSize', () => {
  it('B / KB / MB', () => {
    expect(formatFileSize(500)).toBe('500 B')
    expect(formatFileSize(2048)).toBe('2 KB')
    expect(formatFileSize(1572864)).toBe('1.5 MB')
  })
})
