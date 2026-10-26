/**
 * 社員が出す年末調整の申告（year_end_submissions）と、源泉徴収票の交付（withholding_slip_deliveries）の読み書き。
 * 041・ADR 0027。業務の判断はしない（申告の中身の検査は domain/year-end.ts の declarationSchema）。
 *
 * 【誰が何を変えられるか】RLS とトリガ（app.guard_year_end_submission）が決める
 *   本人   : 自分の申告を作る・直す・出す（取り込まれるまで）。電子交付への同意（いつでも）
 *   管理者 : 取り込む（accepted）・差し戻す（draft）。申告の中身と同意は変えない
 *   交付   : 管理者だけが作る。本人は自分の分を読むだけ
 */

import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type { Json } from '@/lib/supabase/database.types'

import { readDeclaration, type YearEndDeclaration } from './domain/year-end'

export type SubmissionStatus = 'draft' | 'submitted' | 'accepted'

export interface YearEndSubmission {
  id: string
  memberId: string
  year: number
  declaration: YearEndDeclaration
  broken: boolean
  status: SubmissionStatus
  submittedAt: string | null
  acceptedAt: string | null
  electronicConsentAt: string | null
  updatedAt: string
}

const SUBMISSION_COLUMNS = 'id, member_id, year, declaration, status, submitted_at, accepted_at, electronic_consent_at, updated_at'

interface SubmissionRow {
  id: string
  member_id: string
  year: number
  declaration: unknown
  status: string
  submitted_at: string | null
  accepted_at: string | null
  electronic_consent_at: string | null
  updated_at: string
}

function toSubmission(row: SubmissionRow): YearEndSubmission {
  const { declaration, broken } = readDeclaration(row.declaration)
  return {
    id: row.id,
    memberId: row.member_id,
    year: row.year,
    declaration,
    broken,
    status: row.status === 'accepted' ? 'accepted' : row.status === 'submitted' ? 'submitted' : 'draft',
    submittedAt: row.submitted_at,
    acceptedAt: row.accepted_at,
    electronicConsentAt: row.electronic_consent_at,
    updatedAt: row.updated_at,
  }
}

export async function getSubmission(organizationId: string, memberId: string, year: number): Promise<YearEndSubmission | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('year_end_submissions')
    .select(SUBMISSION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('year', year)
    .maybeSingle()
  if (error) throw new Error(`年末調整の申告を読めませんでした: ${error.message}`)
  return data === null ? null : toSubmission(data as SubmissionRow)
}

export async function listSubmissions(organizationId: string, year: number): Promise<Map<string, YearEndSubmission>> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('year_end_submissions')
    .select(SUBMISSION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('year', year)
  if (error) throw new Error(`年末調整の申告を読めませんでした: ${error.message}`)
  return new Map((data ?? []).map((row) => [row.member_id, toSubmission(row as SubmissionRow)]))
}

/**
 * 本人が申告を保存する（下書き・提出）。取り込まれた後は 'accepted' を返して何もしない。
 * 本人のセッションで呼ぶ（RLS とトリガが本人であることを確かめる）。
 */
export async function saveOwnSubmission(input: {
  organizationId: string
  userId: string
  memberId: string
  year: number
  declaration: YearEndDeclaration
  submit: boolean
}): Promise<'saved' | 'accepted'> {
  const existing = await getSubmission(input.organizationId, input.memberId, input.year)
  if (existing?.status === 'accepted') return 'accepted'
  const supabase = await createClient()
  const values = {
    declaration: input.declaration as unknown as Json,
    status: input.submit ? 'submitted' : 'draft',
    submitted_at: input.submit ? new Date().toISOString() : null,
    updated_by: input.userId,
  }
  if (existing === null) {
    const { error } = await supabase.from('year_end_submissions').insert({
      organization_id: input.organizationId,
      member_id: input.memberId,
      year: input.year,
      ...values,
      created_by: input.userId,
    })
    if (error) throw new Error(`年末調整の申告を保存できませんでした: ${error.message}`)
    return 'saved'
  }
  const { error } = await supabase
    .from('year_end_submissions')
    .update(values)
    .eq('organization_id', input.organizationId)
    .eq('id', existing.id)
    .neq('status', 'accepted')
  if (error) throw new Error(`年末調整の申告を保存できませんでした: ${error.message}`)
  return 'saved'
}

/** 本人が、源泉徴収票を電子で受け取ることに同意する・同意をやめる（取り込まれた後も変えられる） */
export async function setOwnConsent(input: {
  organizationId: string
  userId: string
  memberId: string
  year: number
  consent: boolean
}): Promise<void> {
  const existing = await getSubmission(input.organizationId, input.memberId, input.year)
  const supabase = await createClient()
  const consentAt = input.consent ? new Date().toISOString() : null
  if (existing === null) {
    const { error } = await supabase.from('year_end_submissions').insert({
      organization_id: input.organizationId,
      member_id: input.memberId,
      year: input.year,
      electronic_consent_at: consentAt,
      created_by: input.userId,
      updated_by: input.userId,
    })
    if (error) throw new Error(`同意を保存できませんでした: ${error.message}`)
    return
  }
  // 同意したままもう一度押したときは、初めに同意した日時を残す
  if (input.consent && existing.electronicConsentAt !== null) return
  const { error } = await supabase
    .from('year_end_submissions')
    .update({ electronic_consent_at: consentAt, updated_by: input.userId })
    .eq('organization_id', input.organizationId)
    .eq('id', existing.id)
  if (error) throw new Error(`同意を保存できませんでした: ${error.message}`)
}

/** 管理者が取り込んだ（accepted）・差し戻した（draft）ことを残す */
export async function markSubmission(
  organizationId: string,
  userId: string,
  id: string,
  next: 'accepted' | 'draft',
): Promise<boolean> {
  const supabase = await createClient()
  const values =
    next === 'accepted'
      ? { status: 'accepted', accepted_at: new Date().toISOString(), accepted_by: userId, updated_by: userId }
      : { status: 'draft', accepted_at: null, accepted_by: null, updated_by: userId }
  const { data, error } = await supabase
    .from('year_end_submissions')
    .update(values)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .in('status', next === 'accepted' ? ['submitted'] : ['submitted', 'accepted'])
    .select('id')
  if (error) throw new Error(`年末調整の申告を更新できませんでした: ${error.message}`)
  return (data ?? []).length === 1
}

// ---------------------------------------------------------------------------
// 源泉徴収票の交付
// ---------------------------------------------------------------------------

export interface WithholdingDelivery {
  id: string
  memberId: string
  year: number
  fileId: string
  adjusted: boolean
  publishedAt: string
}

const DELIVERY_COLUMNS = 'id, member_id, year, file_id, adjusted, published_at'

interface DeliveryRow {
  id: string
  member_id: string
  year: number
  file_id: string
  adjusted: boolean
  published_at: string
}

function toDelivery(row: DeliveryRow): WithholdingDelivery {
  return {
    id: row.id,
    memberId: row.member_id,
    year: row.year,
    fileId: row.file_id,
    adjusted: row.adjusted,
    publishedAt: row.published_at,
  }
}

/** いまの交付（作り直した前の分は除く）。memberId を渡さなければ、その会社の全員分（管理者） */
export async function listDeliveries(
  organizationId: string,
  filter: { memberId?: string; year?: number } = {},
): Promise<WithholdingDelivery[]> {
  const supabase = await createClient()
  let query = supabase
    .from('withholding_slip_deliveries')
    .select(DELIVERY_COLUMNS)
    .eq('organization_id', organizationId)
    .is('superseded_at', null)
    .order('year', { ascending: false })
    .limit(500)
  if (filter.memberId !== undefined) query = query.eq('member_id', filter.memberId)
  if (filter.year !== undefined) query = query.eq('year', filter.year)
  const { data, error } = await query
  if (error) throw new Error(`源泉徴収票の交付を読めませんでした: ${error.message}`)
  return (data ?? []).map((row) => toDelivery(row as DeliveryRow))
}

export async function getDelivery(organizationId: string, id: string): Promise<WithholdingDelivery | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('withholding_slip_deliveries')
    .select(DELIVERY_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error(`源泉徴収票の交付を読めませんでした: ${error.message}`)
  return data === null ? null : toDelivery(data as DeliveryRow)
}

/** 交付する（同じ人・年の前の交付は「作り直した」にする） */
export async function insertDelivery(input: {
  organizationId: string
  userId: string
  memberId: string
  year: number
  fileId: string
  adjusted: boolean
}): Promise<string> {
  const supabase = await createClient()
  const now = new Date().toISOString()
  const { error: supersedeError } = await supabase
    .from('withholding_slip_deliveries')
    .update({ superseded_at: now, updated_by: input.userId })
    .eq('organization_id', input.organizationId)
    .eq('member_id', input.memberId)
    .eq('year', input.year)
    .is('superseded_at', null)
  if (supersedeError) throw new Error(`前の交付を更新できませんでした: ${supersedeError.message}`)
  const { data, error } = await supabase
    .from('withholding_slip_deliveries')
    .insert({
      organization_id: input.organizationId,
      member_id: input.memberId,
      year: input.year,
      file_id: input.fileId,
      adjusted: input.adjusted,
      published_at: now,
      created_by: input.userId,
      updated_by: input.userId,
    })
    .select('id')
    .single()
  if (error) throw new Error(`源泉徴収票を交付できませんでした: ${error.message}`)
  return data.id
}
