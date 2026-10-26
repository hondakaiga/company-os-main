/**
 * 年末調整（year_end_adjustments）の読み書き。040・ADR 0026。
 * 見られるのは admin 以上だけ（RLS）。業務の判断はしない（計算は domain/year-end.ts）。
 */

import 'server-only'

import { createClient } from '@/lib/supabase/server'
import type { Json } from '@/lib/supabase/database.types'

import { readDeclaration, readYearEndResult, type YearEndDeclaration, type YearEndResult } from './domain/year-end'

export interface YearEndRecord {
  id: string
  memberId: string
  year: number
  declaration: YearEndDeclaration
  /** 申告内容が壊れていて読めなかった（空として読んだ） */
  broken: boolean
  status: 'draft' | 'finalized'
  result: YearEndResult | null
  finalizedAt: string | null
  updatedAt: string
}

const COLUMNS = 'id, member_id, year, declaration, result, status, finalized_at, updated_at'

interface Row {
  id: string
  member_id: string
  year: number
  declaration: unknown
  result: unknown
  status: string
  finalized_at: string | null
  updated_at: string
}

function toRecord(row: Row): YearEndRecord {
  const { declaration, broken } = readDeclaration(row.declaration)
  return {
    id: row.id,
    memberId: row.member_id,
    year: row.year,
    declaration,
    broken,
    status: row.status === 'finalized' ? 'finalized' : 'draft',
    result: readYearEndResult(row.result),
    finalizedAt: row.finalized_at,
    updatedAt: row.updated_at,
  }
}

export async function listYearEnds(organizationId: string, year: number): Promise<Map<string, YearEndRecord>> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('year_end_adjustments')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('year', year)
  if (error) throw new Error(`年末調整を読めませんでした: ${error.message}`)
  return new Map((data ?? []).map((row) => [row.member_id, toRecord(row as Row)]))
}

export async function getYearEnd(organizationId: string, memberId: string, year: number): Promise<YearEndRecord | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('year_end_adjustments')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('member_id', memberId)
    .eq('year', year)
    .maybeSingle()
  if (error) throw new Error(`年末調整を読めませんでした: ${error.message}`)
  return data === null ? null : toRecord(data as Row)
}

/** 申告内容を保存する（入力中のものだけ。確定したものは先に確定を取り消す） */
export async function saveYearEndDeclaration(
  organizationId: string,
  userId: string,
  memberId: string,
  year: number,
  declaration: YearEndDeclaration,
): Promise<'saved' | 'finalized'> {
  const existing = await getYearEnd(organizationId, memberId, year)
  const supabase = await createClient()
  if (existing === null) {
    const { error } = await supabase.from('year_end_adjustments').insert({
      organization_id: organizationId,
      member_id: memberId,
      year,
      declaration: declaration as unknown as Json,
      created_by: userId,
      updated_by: userId,
    })
    if (error) throw new Error(`年末調整を保存できませんでした: ${error.message}`)
    return 'saved'
  }
  if (existing.status === 'finalized') return 'finalized'
  const { error } = await supabase
    .from('year_end_adjustments')
    .update({ declaration: declaration as unknown as Json, updated_by: userId })
    .eq('organization_id', organizationId)
    .eq('id', existing.id)
    .eq('status', 'draft')
  if (error) throw new Error(`年末調整を保存できませんでした: ${error.message}`)
  return 'saved'
}

/** 確定する（結果を残す）。入力中のものだけ */
export async function finalizeYearEnd(
  organizationId: string,
  userId: string,
  id: string,
  result: YearEndResult,
): Promise<boolean> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('year_end_adjustments')
    .update({
      status: 'finalized',
      result: result as unknown as Json,
      finalized_at: new Date().toISOString(),
      finalized_by: userId,
      updated_by: userId,
    })
    .eq('organization_id', organizationId)
    .eq('id', id)
    .eq('status', 'draft')
    .select('id')
  if (error) throw new Error(`年末調整を確定できませんでした: ${error.message}`)
  return (data ?? []).length === 1
}

/** 確定を取り消して入力中に戻す（結果は消す。申告内容は残す） */
export async function reopenYearEnd(organizationId: string, userId: string, id: string): Promise<boolean> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('year_end_adjustments')
    .update({ status: 'draft', result: null, finalized_at: null, finalized_by: null, updated_by: userId })
    .eq('organization_id', organizationId)
    .eq('id', id)
    .eq('status', 'finalized')
    .select('id')
  if (error) throw new Error(`確定を取り消せませんでした: ${error.message}`)
  return (data ?? []).length === 1
}
