/**
 * Server Action のフォームに data-action-status が付いているかの検査（2026-11-01）。
 *
 * これが無いフォームは、入力の誤りで送り返されたときに入れた内容が消える
 * （src/components/form-reset-guard.tsx）。新しいフォームで付け忘れないよう、ここで止める。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return full.endsWith('.tsx') ? [full] : []
  })
}

describe('useActionState のフォーム', () => {
  it('送信の結果（data-action-status）を持っている', () => {
    const missing: string[] = []
    for (const file of sourceFiles(path.resolve(__dirname, '../../src'))) {
      const source = readFileSync(file, 'utf8')
      if (!source.includes('useActionState')) continue
      // useActionState が返す送信の関数の名前
      const dispatchers = [...source.matchAll(/const \[\s*\w+\s*,\s*(\w+)[^\]]*\]\s*=\s*useActionState/g)].map((m) => m[1])
      for (const match of source.matchAll(/<form\b[^>]*?\baction=\{(\w+)\}[^>]*>/g)) {
        const name = match[1]
        // フォームの送信を包んだ関数（declaration-form の submit など）も、属性があれば通す
        if (!dispatchers.includes(name) && match[0].includes('data-action-status')) continue
        if (!dispatchers.includes(name) && !/\bsubmit\b/.test(name ?? '')) continue
        // 削除の確認（チェック 1 つだけ）は、消えて困る入力が無い
        if (file.endsWith(path.join('settings', 'performance', 'master-lists.tsx')) && match[0].includes('row-actions') && name === 'action') continue
        if (!match[0].includes('data-action-status')) missing.push(`${path.relative(process.cwd(), file)}: ${match[0].slice(0, 80)}`)
      }
    }
    expect(missing).toEqual([])
  })
})
