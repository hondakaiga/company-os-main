import 'server-only'

import { z } from 'zod'

import type { Json } from '@/lib/supabase/database.types'
import { createAdminClient } from '@/lib/supabase/admin'

/**
 * AI の抽出結果を記録する。
 *
 * 【extracted と accepted の両方を保存する理由】
 *   AI が出した値と、人間が最終的に確定した値の差が誤読率になる。
 *   運用しながら精度を測れないと、閾値を上げるべきか下げるべきか判断できない
 *   （設計提案書 8-1 リスク 7）。
 *
 * 【service_role を使う理由】
 *   authenticated に ai_reviews への INSERT 権限を与えていない。
 *   AI の記録を利用者が改ざんできると、誤読率の測定が意味を失う。
 */
export interface AiReviewInput {
  organizationId: string
  targetType: 'expense' | 'received_invoice'
  /** 記録時点で対象が未作成の場合は null（アップロード直後など）。 */
  targetId: string | null
  provider: string
  model: string
  rawResponse: unknown
  extracted: Record<string, unknown>
  confidence: number | null
}

function toJson(value: unknown): Json | null {
  if (value === undefined || value === null) return null
  try {
    return JSON.parse(JSON.stringify(value)) as Json
  } catch {
    return null
  }
}

export async function recordAiReview(input: AiReviewInput): Promise<string | null> {
  try {
    const supabase = createAdminClient()

    const { data, error } = await supabase
      .from('ai_reviews')
      .insert({
        organization_id: input.organizationId,
        target_type: input.targetType,
        // 対象未作成のときは、後から expense に紐付けるためのプレースホルダ
        target_id: input.targetId ?? '00000000-0000-0000-0000-000000000000',
        provider: input.provider,
        model: input.model,
        raw_response: toJson(input.rawResponse),
        extracted: toJson(input.extracted) ?? {},
        confidence: input.confidence,
      })
      .select('id')
      .single()

    if (error) {
      console.error('[ai] 読み取り結果の記録に失敗しました', error.message)
      return null
    }

    return z.object({ id: z.string() }).parse(data).id
  } catch (cause) {
    console.error('[ai] 読み取り結果の記録に失敗しました', cause)
    return null
  }
}

/** 申請確定時に、対象の経費と人間が確定した値を紐付ける。 */
export async function attachAcceptedValues(
  reviewId: string,
  organizationId: string,
  targetId: string,
  accepted: Record<string, unknown>,
): Promise<void> {
  try {
    const supabase = createAdminClient()

    const { error } = await supabase
      .from('ai_reviews')
      .update({ target_id: targetId, accepted: toJson(accepted) })
      .eq('id', reviewId)
      .eq('organization_id', organizationId)

    if (error) console.error('[ai] 確定値の記録に失敗しました', error.message)
  } catch (cause) {
    console.error('[ai] 確定値の記録に失敗しました', cause)
  }
}

/** 対象が作られた後で、読み取り結果をその対象に紐付ける（確定値はまだ入れない）。 */
export async function linkAiReview(reviewId: string, organizationId: string, targetId: string): Promise<void> {
  try {
    const supabase = createAdminClient()
    const { error } = await supabase
      .from('ai_reviews')
      .update({ target_id: targetId })
      .eq('id', reviewId)
      .eq('organization_id', organizationId)
    if (error) console.error('[ai] 読み取り結果の紐付けに失敗しました', error.message)
  } catch (cause) {
    console.error('[ai] 読み取り結果の紐付けに失敗しました', cause)
  }
}

/** 人が確認した値を、その対象の読み取り結果に記録する（誤読率の測定用）。 */
export async function recordAcceptedForTarget(
  organizationId: string,
  targetType: 'expense' | 'received_invoice',
  targetId: string,
  accepted: Record<string, unknown>,
): Promise<void> {
  try {
    const supabase = createAdminClient()
    const { error } = await supabase
      .from('ai_reviews')
      .update({ accepted: toJson(accepted) })
      .eq('organization_id', organizationId)
      .eq('target_type', targetType)
      .eq('target_id', targetId)
    if (error) console.error('[ai] 確定値の記録に失敗しました', error.message)
  } catch (cause) {
    console.error('[ai] 確定値の記録に失敗しました', cause)
  }
}
