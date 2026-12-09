import 'server-only'

/**
 * 公開された法令値ファイルを取りに行く（ADR 0042）。
 *
 * 【なぜ必要か】
 *   給与の料率・税額表は期間つきで、期間の外では計算を止める（rates.ts）。
 *   導入から時間がたって運営が各社の環境に入れなくなっても、時間が来て計算が止まらないように、
 *   新しい年度の表は運営が公開する法令値ファイルで届け、各社のアプリが自分で取りに行く。
 *   会社の担当者が行うことは何もない。
 *
 * 【いつ取りに行くか】
 *   給与明細を使う会社の画面・操作（requireMember）から呼ぶ。インスタンスごとに 6 時間に 1 回まで。
 *   失敗したときは 30 分後にもう一度。Vercel の定期実行や DB の保存は使わない（足すものを増やさない）。
 *
 * 【失敗しても止めない】
 *   取りに行けない・形が正しくない・期限を操作しようとしている、のどれでも、
 *   いまの表のまま動く（足りない期間は rates.ts の決まりどおり「料率が未登録」で止まる）。
 *   例外は投げない。呼んだ画面を遅らせないため、待つのは最長 3 秒。
 *
 * 【取得先】
 *   既定は元本（テンプレート）のリポジトリの公開ファイル。環境変数 PAYROLL_RULES_PACK_URL で差し替えられる。
 *   公開されたファイルだけを一方向に読み、会社のデータは何も送らない。
 */

import { applyRulesPack, appliedRulesPackVersion, parseRulesPack } from '@/modules/payroll/domain/rules-pack'

const DEFAULT_URL = 'https://raw.githubusercontent.com/hondakaiga/company-os-main/main/rules/payroll-rules-pack.json'

const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000
const FAILURE_TTL_MS = 30 * 60 * 1000
const TIMEOUT_MS = 3000
const MAX_BYTES = 2 * 1024 * 1024
/** 期限を遠い先へ動かして「期限切れ」の知らせを消す、ということが起きないようにする上限 */
const MAX_REVIEW_AHEAD_DAYS = 400

interface LoaderState {
  checkedAt: number
  ok: boolean
  /** 最後に取り込めた時刻（ISO） */
  lastSuccessAt: string | null
  lastMessage: string | null
  inflight: Promise<void> | null
}

const state: LoaderState = { checkedAt: 0, ok: false, lastSuccessAt: null, lastMessage: null, inflight: null }

function todayInJapan(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000)
}

async function fetchOnce(): Promise<void> {
  const url = process.env['PAYROLL_RULES_PACK_URL']?.trim() || DEFAULT_URL
  try {
    if (!url.startsWith('https://')) throw new Error('取得先が https ではありません')
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) throw new Error(`取得先が ${response.status} を返しました`)
    const text = await response.text()
    if (text.length > MAX_BYTES) throw new Error('ファイルが大きすぎます')

    const parsed = parseRulesPack(JSON.parse(text))
    if (!parsed.ok) throw new Error(parsed.message)
    if (daysBetween(todayInJapan(), parsed.pack.reviewBy) > MAX_REVIEW_AHEAD_DAYS) {
      throw new Error('確認期限が遠すぎます')
    }

    applyRulesPack(parsed.pack)
    state.ok = true
    state.lastSuccessAt = new Date().toISOString()
    state.lastMessage = null
  } catch (cause) {
    state.ok = false
    state.lastMessage = cause instanceof Error ? cause.message : '取り込めませんでした'
    console.error('[rules-pack] 法令値ファイルを取り込めませんでした:', state.lastMessage)
  } finally {
    state.checkedAt = Date.now()
    state.inflight = null
  }
}

/** 法令値ファイルが古ければ取りに行く。例外は投げない。 */
export async function ensurePayrollRules(): Promise<void> {
  if (state.inflight) return state.inflight
  const ttl = state.ok || state.checkedAt === 0 ? SUCCESS_TTL_MS : FAILURE_TTL_MS
  if (state.checkedAt !== 0 && Date.now() - state.checkedAt < ttl) return
  state.inflight = fetchOnce()
  return state.inflight
}

export interface RulesPackStatus {
  /** 取り込んだ法令値ファイルの版（取り込んでいなければ null） */
  version: string | null
  lastSuccessAt: string | null
  /** 最後の取得が失敗していれば、その理由 */
  problem: string | null
}

/** 画面に出す、取り込みの状態 */
export function rulesPackStatus(): RulesPackStatus {
  return { version: appliedRulesPackVersion(), lastSuccessAt: state.lastSuccessAt, problem: state.ok ? null : state.lastMessage }
}
