import 'server-only'

import { z } from 'zod'

import { createAdminClient } from '@/lib/supabase/admin'
import type { Json } from '@/lib/supabase/database.types'
import { createClient } from '@/lib/supabase/server'

import {
  INTEGRATION_PROVIDERS,
  parseIntegrationConfig,
  type GoogleDriveConfig,
  type GoogleSheetsConfig,
  type IntegrationProvider,
} from './domain/integration'

const rowSchema = z.object({
  provider: z.string(),
  is_enabled: z.boolean(),
  config: z.unknown(),
})

export interface IntegrationState<C> {
  provider: IntegrationProvider
  isEnabled: boolean
  config: C
}

export interface IntegrationStates {
  google_drive: IntegrationState<GoogleDriveConfig>
  google_sheets: IntegrationState<GoogleSheetsConfig>
}

/**
 * 未登録の連携は「OFF・既定設定」として扱う。
 *
 * 行が無い状態と OFF の状態を呼び出し側に区別させない。
 * 新しい会社では行が 1 つも無いのが正常であり、それでも全機能が動く。
 */
function defaults(): IntegrationStates {
  return {
    google_drive: {
      provider: 'google_drive',
      isEnabled: false,
      config: parseIntegrationConfig('google_drive', {}),
    },
    google_sheets: {
      provider: 'google_sheets',
      isEnabled: false,
      config: parseIntegrationConfig('google_sheets', {}),
    },
  }
}

function applyRows(
  states: IntegrationStates,
  rows: readonly z.infer<typeof rowSchema>[],
): IntegrationStates {
  for (const row of rows) {
    if (row.provider === 'google_drive') {
      states.google_drive = {
        provider: 'google_drive',
        isEnabled: row.is_enabled,
        config: parseIntegrationConfig('google_drive', row.config),
      }
    } else if (row.provider === 'google_sheets') {
      states.google_sheets = {
        provider: 'google_sheets',
        isEnabled: row.is_enabled,
        config: parseIntegrationConfig('google_sheets', row.config),
      }
    }
  }
  return states
}

/**
 * 画面表示用。RLS 越しに読むため owner のみ取得できる（migration 003）。
 */
export async function getIntegrations(organizationId: string): Promise<IntegrationStates> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('integrations')
    .select('provider, is_enabled, config')
    .eq('organization_id', organizationId)
    .in('provider', [...INTEGRATION_PROVIDERS])

  if (error) throw new Error(`連携設定の取得に失敗しました: ${error.message}`)

  return applyRows(defaults(), z.array(rowSchema).parse(data ?? []))
}

/**
 * 保存処理から呼ぶ版。
 *
 * ファイル保存先の判定は「誰が操作しているか」に依存してはならない。
 * member がアップロードしても owner がアップロードしても同じ場所に入る必要がある。
 * integrations の閲覧は owner に限定されているため、ここは admin クライアントで読む。
 */
export async function getIntegrationsForSystem(
  organizationId: string,
): Promise<IntegrationStates> {
  const supabase = createAdminClient()

  const { data, error } = await supabase
    .from('integrations')
    .select('provider, is_enabled, config')
    .eq('organization_id', organizationId)
    .in('provider', [...INTEGRATION_PROVIDERS])

  if (error) throw new Error(`連携設定の取得に失敗しました: ${error.message}`)

  return applyRows(defaults(), z.array(rowSchema).parse(data ?? []))
}

export async function saveIntegration(input: {
  organizationId: string
  provider: IntegrationProvider
  isEnabled: boolean
  config: Record<string, Json>
  updatedBy: string
}): Promise<void> {
  const supabase = await createClient()

  const { error } = await supabase.from('integrations').upsert(
    {
      organization_id: input.organizationId,
      provider: input.provider,
      is_enabled: input.isEnabled,
      config: input.config,
      updated_by: input.updatedBy,
    },
    { onConflict: 'organization_id,provider' },
  )

  if (error) throw new Error(`連携設定の保存に失敗しました: ${error.message}`)
}
