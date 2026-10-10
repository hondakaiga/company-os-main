#!/usr/bin/env tsx
/**
 * vercel.json に Vercel が受け付けない項目が無いか検査する。
 *
 *   npm run check:vercel
 *
 * 【なぜ必要か】
 *   vercel.json の誤りは、ローカルのビルドでは一切検出されない。
 *   Vercel にデプロイした瞬間に初めて失敗する。
 *
 *   実際に "comment" という項目で説明を書いてしまい、
 *   顧客環境の最初のデプロイが失敗した。JSON にコメントを書く仕組みが無いため、
 *   説明はコードのコメントか docs に書くこと。
 *
 * 【allow list にする理由】
 *   Vercel の全項目を網羅する必要はない。
 *   このリポジトリが実際に使う項目だけを許可し、それ以外は止める。
 *   新しい項目を使いたくなったら、ここに足してから使う。
 */

import { readFileSync } from 'node:fs'

const FILE = 'vercel.json'

/** このリポジトリが使ってよい最上位の項目。 */
const ALLOWED_TOP_LEVEL = new Set(['$schema', 'regions', 'crons'])

/**
 * 1 日に 2 回以上動く Cron を許すか。
 *
 * Vercel の無料プラン（Hobby）は Cron を 1 日 1 回しか許さない。
 * 毎時などの式を書くと、ローカルでは何も起きず、デプロイした瞬間に
 * 「Hobby accounts are limited to daily cron jobs」で失敗する。
 * 実際に 2026-10-09 にこれでデプロイが止まり、翌日まで気づかなかった。
 * Pro 以上の顧客だけ true にする。
 */
const ALLOW_SUBDAILY_CRON = false

/** crons の各要素が持ってよい項目（Vercel の仕様）。 */
const ALLOWED_CRON = new Set(['path', 'schedule'])

function fail(message: string): never {
  console.error(`${FILE}: ${message}`)
  process.exit(1)
}

function main(): void {
  let parsed: unknown

  try {
    parsed = JSON.parse(readFileSync(FILE, 'utf8'))
  } catch (cause) {
    fail(`JSON として読めません: ${cause instanceof Error ? cause.message : String(cause)}`)
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    fail('最上位はオブジェクトである必要があります')
  }

  const config = parsed as Record<string, unknown>

  for (const key of Object.keys(config)) {
    if (!ALLOWED_TOP_LEVEL.has(key)) {
      fail(
        `使われていない項目 "${key}" があります。`
        + ' Vercel が知らない項目があるとデプロイが失敗します。'
        + ` 意図的に使う場合は ${'scripts/check-vercel-json.ts'} の ALLOWED_TOP_LEVEL に足してください。`,
      )
    }
  }

  // regions: サーバー処理を動かす場所。
  // データベース（Supabase）と同じ地域に置かないと、画面を開くたびに
  // 地球の反対側まで往復することになり、体感速度が大きく落ちる。
  const regions = config['regions']
  if (regions !== undefined) {
    if (!Array.isArray(regions) || regions.length === 0) {
      fail('"regions" は 1 つ以上の地域コードの配列である必要があります（例: ["sin1"]）')
    }
    for (const region of regions) {
      if (typeof region !== 'string' || !/^[a-z]{3}\d$/.test(region)) {
        fail(`"regions" に地域コードでない値 ${JSON.stringify(region)} があります（例: hnd1, sin1, iad1）`)
      }
    }
  }

  const crons = config['crons']
  if (crons === undefined) return

  if (!Array.isArray(crons)) fail('"crons" は配列である必要があります')

  for (const [index, entry] of crons.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      fail(`crons[${index}] はオブジェクトである必要があります`)
    }

    const cron = entry as Record<string, unknown>

    for (const key of Object.keys(cron)) {
      if (!ALLOWED_CRON.has(key)) {
        fail(
          `crons[${index}] に "${key}" があります。`
          + ' Vercel は path と schedule 以外を受け付けず、デプロイが失敗します。'
          + ' 説明を残したい場合は、JSON ではなく呼び出される Route Handler のコメントに書いてください。',
        )
      }
    }

    if (typeof cron['path'] !== 'string' || !cron['path'].startsWith('/')) {
      fail(`crons[${index}].path は "/" で始まる文字列である必要があります`)
    }

    const schedule = cron['schedule']
    if (typeof schedule !== 'string' || schedule.trim().split(/\s+/).length !== 5) {
      fail(`crons[${index}].schedule は 5 つの項目からなる cron 式である必要があります`)
    }

    // 分と時が 1 つの数字でなければ、1 日に 2 回以上動く（*, */5, 1,13, 1-3 など）
    const [minute, hour] = schedule.trim().split(/\s+/)
    if (!ALLOW_SUBDAILY_CRON && !(/^\d{1,2}$/.test(minute!) && /^\d{1,2}$/.test(hour!))) {
      fail(
        `crons[${index}].schedule "${schedule}" は 1 日に 2 回以上動きます。`
        + ' Vercel の無料プラン（Hobby）では、この式があるとデプロイ全体が失敗します。'
        + ' 1 日 1 回の式（例: "0 13 * * *"）にするか、Pro の場合は ALLOW_SUBDAILY_CRON を true にしてください。',
      )
    }
  }

  console.log(`${FILE}: 問題なし（cron ${crons.length} 件）`)
}

main()
