/**
 * 構築ツールの画面への表示と、質問の受け答え。
 *
 * 【表示をためておく仕組み】
 *   裏で作業を進めながら質問をするときに、裏の作業の表示が流れると、質問の行と混ざって読めなくなる。
 *   holdOutput() を呼ぶと表示をためておき、releaseOutput() でまとめて出す。
 *   （以前は Google の設定を待つ間に使っていた。いまは使う場面は無いが、失敗の表示の前に必ず吐き出す）
 */

import { readFileSync } from 'node:fs'
import readline from 'node:readline'

export class SetupError extends Error {}

const color = (code: number) => (text: string) => `\u001b[${code}m${text}\u001b[0m`
export const bold = color(1)
export const green = color(32)
export const yellow = color(33)
export const red = color(31)

let held: string[] | null = null

function print(line: string): void {
  if (held !== null) held.push(line)
  else console.log(line)
}

/** 表示をためておく（質問を待っている間、裏の作業の表示を混ぜないため）。 */
export function holdOutput(): void {
  held ??= []
}

/** ためた表示をまとめて出し、以後はそのまま出す。 */
export function releaseOutput(): void {
  const lines = held ?? []
  held = null
  for (const line of lines) console.log(line)
}

export function step(title: string): void {
  print(`\n${bold(`■ ${title}`)}`)
}
export function ok(text: string): void {
  print(`  ${green('✔')} ${text}`)
}
export function info(text: string): void {
  print(`  ${text}`)
}
export function warn(text: string): void {
  print(`  ${yellow('!')} ${text}`)
}

// ────────────────────────────────────────────── 質問

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true })
let muted = false
// 伏せ字の入力のあいだは、打った文字を画面に出さない
const rlAny = rl as unknown as { _writeToOutput: (s: string) => void }
const originalWrite = rlAny._writeToOutput.bind(rl)
rlAny._writeToOutput = (s: string) => {
  if (muted && !s.includes('\n')) return
  originalWrite(s)
}

// 入力は 1 行ずつ順に受け取る（貼り付けで複数行がまとめて届いても、取りこぼさない）
const buffered: string[] = []
const waiting: Array<{ resolve: (line: string) => void; reject: (e: Error) => void }> = []
let inputClosed = false
rl.on('line', (line) => {
  const next = waiting.shift()
  if (next) next.resolve(line.trim())
  else buffered.push(line.trim())
})
rl.on('close', () => {
  inputClosed = true
  for (const w of waiting.splice(0)) w.reject(new SetupError('入力が途中で終わりました'))
})

export function closeInput(): void {
  rl.close()
}

function question(prompt: string): Promise<string> {
  process.stdout.write(prompt)
  const line = buffered.shift()
  if (line !== undefined) return Promise.resolve(line)
  if (inputClosed) return Promise.reject(new SetupError('入力が途中で終わりました'))
  return new Promise((resolve, reject) => waiting.push({ resolve, reject }))
}

// ────────────────────────────────────────────── 先に書いておいた答え
//
// ご記入シートから分かる答え（秘密でないものだけ）を JSON に書いておき、
//   npm run setup:company -- --answers .setup/<識別子>-answers.json
// で渡すと、その質問は聞かずに進む。キーは質問の文の書き出し（例: "会社名"）。
// 合わない値（形が違う・候補にない）は、その質問だけ普段どおり聞く。
// 秘密の値（トークン・キー）は、ファイルからは決して読まない（askSecret は対象外）。

let presets: Array<[string, string]> = []

/** 先に書いておいた答えを読み込む。 */
export function loadPresets(file: string): number {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new SetupError(`答えのファイル（${file}）を読めませんでした: ${String(e)}`)
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SetupError(`答えのファイル（${file}）は { "質問の書き出し": "答え" } の形にしてください`)
  }
  presets = Object.entries(raw as Record<string, unknown>)
    .filter(([k]) => !k.startsWith('_'))
    .map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 'y' : 'n') : String(v)])
  // 長いキーを先に見る（「会社名」が「会社名（正式）」より先に当たらないように）
  presets.sort((a, b) => b[0].length - a[0].length)
  return presets.length
}

function presetFor(label: string): string | undefined {
  return presets.find(([key]) => label.startsWith(key))?.[1]
}

export async function ask(label: string, opts: { def?: string; validate?: (v: string) => string | null } = {}) {
  const preset = presetFor(label)
  if (preset !== undefined) {
    const value = preset === '' ? opts.def || '' : preset
    const problem = opts.validate?.(value) ?? (value === '' ? '空です' : null)
    if (problem === null) {
      console.log(`  ${label}: ${value === '-' ? '（なし）' : value} ${green('← 答えのファイルから')}`)
      return value
    }
    console.log(`    ${yellow(`答えのファイルの「${preset}」は使えません（${problem}）。入力してください`)}`)
  }
  for (;;) {
    const suffix = opts.def !== undefined && opts.def !== '' && opts.def !== '-' ? `（Enter で「${opts.def}」）` : ''
    const answer = (await question(`  ${label}${suffix}: `)) || opts.def || ''
    const problem = opts.validate?.(answer) ?? (answer === '' ? '入力してください' : null)
    if (problem === null) return answer
    console.log(`    ${red(problem)}`)
  }
}

/** 使わないなら Enter で飛ばせる質問。飛ばしたら null。 */
export async function askOptional(label: string, validate?: (v: string) => string | null): Promise<string | null> {
  const answer = await ask(`${label}（無ければ Enter）`, {
    def: '-',
    validate: (v) => (v === '-' ? null : (validate?.(v) ?? null)),
  })
  return answer === '-' ? null : answer
}

export async function askSecret(label: string, opts: { optional?: boolean; prefix?: string } = {}) {
  for (;;) {
    const hint = opts.optional ? '使わない・入れ直さないなら Enter。' : ''
    const pendingAnswer = question(`  ${label}（${hint}打った文字は表示されません）: `)
    muted = true
    const answer = await pendingAnswer
    muted = false
    process.stdout.write('\n')
    if (answer === '' && opts.optional) return ''
    if (answer === '') {
      console.log(`    ${red('入力してください')}`)
      continue
    }
    if (answer.includes('•')) {
      console.log(`    ${red('伏せ字（•）が混ざっています。画面の目のマークで表示してからコピーしてください')}`)
      continue
    }
    if (opts.prefix !== undefined && !answer.startsWith(opts.prefix)) {
      console.log(`    ${red(`「${opts.prefix}」で始まる値のはずです。貼るものを確かめてください`)}`)
      continue
    }
    return answer
  }
}

export async function yesNo(label: string, def: boolean): Promise<boolean> {
  const answer = await ask(`${label}（はい = y ／ いいえ = n）`, {
    def: def ? 'y' : 'n',
    validate: (v) => (/^[yn]$/i.test(v) ? null : 'y か n で答えてください'),
  })
  return answer.toLowerCase() === 'y'
}

export async function choose<T>(label: string, items: readonly T[], show: (item: T) => string): Promise<T> {
  if (items.length === 0) throw new SetupError(`${label}の候補が 1 つもありません`)
  if (items.length === 1) {
    info(`${label}: ${show(items[0] as T)}`)
    return items[0] as T
  }
  const preset = presetFor(label)
  if (preset !== undefined && preset !== '') {
    const hits = items.filter((item) => show(item) === preset || show(item).startsWith(`${preset}（`))
    if (hits.length === 1) {
      console.log(`  ${label}: ${show(hits[0] as T)} ${green('← 答えのファイルから')}`)
      return hits[0] as T
    }
    console.log(`    ${yellow(`答えのファイルの「${preset}」に合う候補が ${hits.length} 件でした。番号で選んでください`)}`)
  }
  items.forEach((item, i) => info(`  ${i + 1}. ${show(item)}`))
  const answer = await ask(`${label}の番号`, {
    validate: (v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= items.length ? null : '番号で答えてください'),
  })
  return items[Number(answer) - 1] as T
}

/** 止まったときの表示（どのツールでも同じ形にする）。 */
export function reportFailure(error: unknown, retry: string): void {
  releaseOutput()
  console.log(`\n${red(bold('止まりました'))}`)
  const message =
    error instanceof SetupError
      ? error.message
      : error instanceof TypeError && error.message === 'fetch failed'
        ? `通信できませんでした（${String((error as { cause?: unknown }).cause ?? '')}）。インターネットにつながっているか確かめてください`
        : String(error)
  console.log(`  ${message}`)
  console.log(`  原因を直してから、もう一度 ${retry} を実行すると、続きから進みます。`)
}
