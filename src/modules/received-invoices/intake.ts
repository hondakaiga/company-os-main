/**
 * 受け取った請求書ファイルを AI で読み、下書きの値を作る（画面・メール転送で共通）。
 *
 * 【AI が無くても動く】
 *   AI が未設定・失敗でも、空欄の下書きを返す。登録は止めない（要件 9-1 と同じ考え方）。
 */

import 'server-only'

import { extractReceivedInvoice } from '@/modules/ai/invoice-extract'
import { resolveExtractionConfig } from '@/modules/ai/receipt-extract'
import { recordAiReview } from '@/modules/ai/repository'

import { guessPartner, type PartnerCandidate } from './domain/received-invoice'

export interface IntakeDraft {
  partnerId: string | null
  issuerName: string | null
  invoiceNumber: string | null
  amount: number | null
  issueDate: string | null
  dueDate: string | null
  aiConfidence: number | null
  aiReviewId: string | null
}

export const EMPTY_DRAFT: IntakeDraft = {
  partnerId: null,
  issuerName: null,
  invoiceNumber: null,
  amount: null,
  issueDate: null,
  dueDate: null,
  aiConfidence: null,
  aiReviewId: null,
}

export async function readInvoiceDraft(
  organizationId: string,
  bytes: Uint8Array,
  mimeType: string,
  partners: readonly PartnerCandidate[],
): Promise<IntakeDraft> {
  const config = resolveExtractionConfig()
  if (config === null) return EMPTY_DRAFT

  const result = await extractReceivedInvoice(bytes, mimeType, config)
  if (result === null) return EMPTY_DRAFT

  const { extraction } = result

  const aiReviewId = await recordAiReview({
    organizationId,
    targetType: 'received_invoice',
    targetId: null,
    provider: result.provider,
    model: result.model,
    rawResponse: result.raw,
    extracted: { ...extraction },
    confidence: extraction.confidence,
  })

  return {
    partnerId: guessPartner(extraction, partners),
    issuerName: extraction.issuerName,
    invoiceNumber: extraction.invoiceNumber,
    amount: extraction.amount,
    issueDate: extraction.issueDate,
    dueDate: extraction.dueDate,
    aiConfidence: extraction.confidence,
    aiReviewId,
  }
}
