/**
 * 組織と会社設定の読み書き。
 *
 * RLS が効くクライアント（server.ts）を使う。
 * 変更できるのは owner のみだが、それはポリシー側が保証する。
 * ここではスコープを組織に絞ることだけを担保する。
 */

import 'server-only'

import { z } from 'zod'

import { createClient } from '@/lib/supabase/server'

import {
  parseOrganizationSettings,
  type OrganizationSettings,
  type OrganizationSettingRow,
} from './settings'

const organizationRowSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  legal_name: z.string().nullable(),
  is_active: z.boolean(),
})

export type Organization = z.infer<typeof organizationRowSchema>

export async function getOrganization(organizationId: string): Promise<Organization> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('organizations')
    .select('id, slug, name, legal_name, is_active')
    .eq('id', organizationId)
    .single()

  if (error) throw new Error(`組織の取得に失敗しました: ${error.message}`)

  return organizationRowSchema.parse(data)
}

export async function getSettings(organizationId: string): Promise<{
  settings: OrganizationSettings
  warnings: string[]
}> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('organization_settings')
    .select('key, value')
    .eq('organization_id', organizationId)

  if (error) throw new Error(`会社設定の取得に失敗しました: ${error.message}`)

  return parseOrganizationSettings((data ?? []) as OrganizationSettingRow[])
}

export async function updateOrganization(
  organizationId: string,
  patch: { name?: string; legal_name?: string | null },
): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase.from('organizations').update(patch).eq('id', organizationId)

  if (error) throw new Error(`組織の更新に失敗しました: ${error.message}`)
}

/**
 * 会社設定をまとめて保存する。
 *
 * 渡された key だけを更新し、渡されなかった key は触らない。
 * 画面がタブごとに分かれているため、他のタブの設定を消してしまわないようにする。
 */
export async function upsertSettings(
  organizationId: string,
  updatedBy: string,
  values: Record<string, unknown>,
): Promise<void> {
  const entries = Object.entries(values)
  if (entries.length === 0) return

  const supabase = await createClient()

  const rows = entries.map(([key, value]) => ({
    organization_id: organizationId,
    key,
    // 未設定は null として保存する。
    // PostgREST は JSON の null を SQL の NULL として書き込むため、
    // value 列は null を許可していなければならない（014_settings_nullable.sql）。
    // 「行を消して未設定にする」は使えない。DELETE はどのテーブルにも与えていない。
    value: (value ?? null) as never,
    updated_by: updatedBy,
  }))

  const { error } = await supabase
    .from('organization_settings')
    .upsert(rows, { onConflict: 'organization_id,key' })

  if (error) throw new Error(`会社設定の保存に失敗しました: ${error.message}`)
}
