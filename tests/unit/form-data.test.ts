import { describe, expect, it } from 'vitest'

import {
  checkbox,
  checkedValues,
  integer,
  list,
  listToText,
  requiredText,
  text,
} from '@/modules/shared/form-data'

function form(values: Record<string, string>): FormData {
  const formData = new FormData()
  for (const [key, value] of Object.entries(values)) formData.set(key, value)
  return formData
}

describe('text', () => {
  it('前後の空白を落とす', () => {
    expect(text(form({ a: '  値  ' }), 'a')).toBe('値')
  })

  it('空欄・空白のみは null にする（空文字を DB に入れない）', () => {
    expect(text(form({ a: '' }), 'a')).toBeNull()
    expect(text(form({ a: '   ' }), 'a')).toBeNull()
    expect(text(form({}), 'a')).toBeNull()
  })
})

describe('requiredText', () => {
  it('空欄は空文字を返す（検証は呼び出し側に任せる）', () => {
    expect(requiredText(form({ a: '' }), 'a')).toBe('')
    expect(requiredText(form({ a: ' x ' }), 'a')).toBe('x')
  })
})

describe('integer', () => {
  it('整数を読み取る', () => {
    expect(integer(form({ n: '42' }), 'n')).toBe(42)
    expect(integer(form({ n: '-5' }), 'n')).toBe(-5)
  })

  it('全角数字・桁区切り・空白を正規化する', () => {
    expect(integer(form({ n: '１２３' }), 'n')).toBe(123)
    expect(integer(form({ n: '1,234' }), 'n')).toBe(1234)
    expect(integer(form({ n: ' 1 000 ' }), 'n')).toBe(1000)
  })

  it('小数・文字列・空欄は null にする', () => {
    expect(integer(form({ n: '1.5' }), 'n')).toBeNull()
    expect(integer(form({ n: 'abc' }), 'n')).toBeNull()
    expect(integer(form({ n: '' }), 'n')).toBeNull()
  })

  it('安全整数を超える値は null にする', () => {
    expect(integer(form({ n: '99999999999999999999' }), 'n')).toBeNull()
  })
})

describe('checkbox', () => {
  it('チェックの有無を boolean にする', () => {
    expect(checkbox(form({ c: 'on' }), 'c')).toBe(true)
    expect(checkbox(form({}), 'c')).toBe(false)
  })
})

describe('list', () => {
  it('改行区切りを配列にする', () => {
    expect(list(form({ v: 'a@x.jp\nb@x.jp' }), 'v')).toEqual(['a@x.jp', 'b@x.jp'])
  })

  it('カンマ（半角・全角）と読点も区切りとして扱う', () => {
    expect(list(form({ v: 'a, b、c，d' }), 'v')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('空行と余分な空白を落とす', () => {
    expect(list(form({ v: ' a \n\n  \n b ' }), 'v')).toEqual(['a', 'b'])
  })

  it('空欄は空配列', () => {
    expect(list(form({ v: '' }), 'v')).toEqual([])
    expect(list(form({}), 'v')).toEqual([])
  })

  it('フォームへ戻せる', () => {
    expect(listToText(['a', 'b'])).toBe('a\nb')
    expect(list(form({ v: listToText(['a', 'b']) }), 'v')).toEqual(['a', 'b'])
  })
})

describe('checkedValues', () => {
  function multi(name: string, values: readonly string[]): FormData {
    const formData = new FormData()
    for (const value of values) formData.append(name, value)
    return formData
  }

  it('同じ name のチェックボックスをすべて拾う', () => {
    expect(checkedValues(multi('e', ['a', 'b', 'c']), 'e')).toEqual(['a', 'b', 'c'])
  })

  it('1 つだけでも拾う', () => {
    expect(checkedValues(multi('e', ['a']), 'e')).toEqual(['a'])
  })

  it('1 つも選ばれていなければ空', () => {
    expect(checkedValues(new FormData(), 'e')).toEqual([])
  })

  it('空白だけの値は捨てる', () => {
    expect(checkedValues(multi('e', ['a', '  ', ' b ']), 'e')).toEqual(['a', 'b'])
  })

  it('list() はチェックボックスの並びには使えない（取り違えの再発防止）', () => {
    // formData.get は最初の 1 つしか返さない。
    // ここが崩れたら、設定画面で選んだ項目が 1 つしか保存されなくなる。
    expect(list(multi('e', ['a', 'b', 'c']), 'e')).toEqual(['a'])
    expect(checkedValues(multi('e', ['a', 'b', 'c']), 'e')).toHaveLength(3)
  })
})
