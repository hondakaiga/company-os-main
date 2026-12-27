/**
 * 社内規定の DB の読み書き（054・ADR 0044）。
 * 読むのは RLS のとおり（見られる規定だけが返る）。書くのは関数だけ（オーナーかは DB が確かめる）。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import type { PolicyVisibility } from './domain/policy'

export interface CompanyPolicy {
  id: string
  title: string
  description: string | null
  visibility: PolicyVisibility
  storagePath: string
  fileName: string
  fileSize: number
  fileUpdatedAt: string
}

const policySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  visibility: z.enum(['all', 'selected']),
  storage_path: z.string(),
  file_name: z.string(),
  file_size: z.coerce.number(),
  file_updated_at: z.string(),
})

const toPolicy = (row: z.infer<typeof policySchema>): CompanyPolicy => ({
  id: row.id,
  title: row.title,
  description: row.description,
  visibility: row.visibility,
  storagePath: row.storage_path,
  fileName: row.file_name,
  fileSize: row.file_size,
  fileUpdatedAt: row.file_updated_at,
})

const COLUMNS = 'id, title, description, visibility, storage_path, file_name, file_size, file_updated_at'

/** 自分が見られる規定（名前の順。消したものは出さない）。 */
export async function listCompanyPolicies(organizationId: string): Promise<CompanyPolicy[]> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('company_policies')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .is('deleted_at', null)
    .order('title', { ascending: true })
  if (error) throw new Error(`社内規定の取得に失敗しました: ${error.message}`)
  return z.array(policySchema).parse(data ?? []).map(toPolicy)
}

/** 1 件（見られないもの・消したものは null）。 */
export async function getCompanyPolicy(organizationId: string, id: string): Promise<CompanyPolicy | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('company_policies')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle()
  if (error) throw new Error(`社内規定の取得に失敗しました: ${error.message}`)
  return data === null ? null : toPolicy(policySchema.parse(data))
}

/** 規定ごとの見られる人（オーナーには全部、ほかの人には自分の行だけが返る）。 */
export async function listPolicyViewers(organizationId: string): Promise<Map<string, string[]>> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('company_policy_viewers')
    .select('policy_id, member_id')
    .eq('organization_id', organizationId)
  if (error) throw new Error(`見られる人の取得に失敗しました: ${error.message}`)
  const map = new Map<string, string[]>()
  for (const row of z.array(z.object({ policy_id: z.string(), member_id: z.string() })).parse(data ?? [])) {
    map.set(row.policy_id, [...(map.get(row.policy_id) ?? []), row.member_id])
  }
  return map
}

const rpcSchema = z.object({ ok: z.boolean(), reason: z.string().optional() }).passthrough()
export type PolicyRpcResult = z.infer<typeof rpcSchema>

function parse(result: { data: unknown; error: { message: string } | null }, label: string): PolicyRpcResult {
  if (result.error) throw new Error(`${label}に失敗しました: ${result.error.message}`)
  return rpcSchema.parse(result.data)
}

export async function saveCompanyPolicy(input: {
  organizationId: string
  policyId: string | null
  title: string
  description: string
  visibility: PolicyVisibility
  viewerIds: string[]
  file: { path: string; name: string; size: number } | null
}) {
  const supabase = await createClient()
  return parse(
    await supabase.rpc('save_company_policy', {
      target_organization_id: input.organizationId,
      target_policy_id: input.policyId,
      target_title: input.title,
      target_description: input.description,
      target_visibility: input.visibility,
      target_viewer_ids: input.viewerIds,
      target_storage_path: input.file?.path ?? null,
      target_file_name: input.file?.name ?? null,
      target_file_size: input.file?.size ?? null,
    }),
    '社内規定の保存',
  )
}

export async function deleteCompanyPolicy(policyId: string) {
  const supabase = await createClient()
  return parse(await supabase.rpc('delete_company_policy', { target_policy_id: policyId }), '社内規定の削除')
}
