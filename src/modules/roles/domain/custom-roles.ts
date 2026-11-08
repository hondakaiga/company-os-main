/**
 * 会社ごとの役職（ADR 0030）の入力の確かめ方と、メンバーの「ロール・役職」の選び方。純粋関数。
 */

import {
  isCapability,
  isStandardRole,
  ROLE_ASSIGNABLE_CAPABILITIES,
  type Capability,
  type MemberRole,
} from '@/modules/auth/domain/roles'

export const ROLE_NAME_MAX = 30

/** メンバーの選択欄で、役職を選んだときの値（ロールと区別するため前に付ける） */
const CUSTOM_PREFIX = 'custom:'

export function customRoleChoice(roleId: string): string {
  return `${CUSTOM_PREFIX}${roleId}`
}

/**
 * 選択欄の値を「ロール」と「役職」に分ける。
 * 役職を選んだときのロールは member（DB の check と同じ。鍵が外れたら member として動く）。
 */
export function parseRoleChoice(
  value: string,
): { ok: true; role: MemberRole; customRoleId: string | null } | { ok: false } {
  if (value.startsWith(CUSTOM_PREFIX)) {
    const id = value.slice(CUSTOM_PREFIX.length)
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false }
    return { ok: true, role: 'member', customRoleId: id }
  }
  // 標準のロールはメンバーとオーナーだけ（045・ADR 0031）。管理者・閲覧のみは選べない
  if (!isStandardRole(value)) return { ok: false }
  return { ok: true, role: value, customRoleId: null }
}

export type RoleInputResult =
  | { ok: true; name: string; capabilities: Capability[] }
  | { ok: false; message: string }

/** 役職の名前とできることを確かめる。並びは一覧の順にそろえる（同じ中身なら同じ値になるように） */
export function validateRoleInput(name: string, capabilities: readonly string[]): RoleInputResult {
  const trimmed = name.trim()
  if (trimmed === '') return { ok: false, message: '役職の名前を入れてください。' }
  if (trimmed.length > ROLE_NAME_MAX) {
    return { ok: false, message: `役職の名前は ${ROLE_NAME_MAX} 文字までにしてください。` }
  }
  const picked = new Set(capabilities.filter(isCapability))
  if (capabilities.some((value) => !isCapability(value))) {
    return { ok: false, message: '選べない項目が含まれています。画面を開き直してください。' }
  }
  if (picked.has('organization.manage')) {
    return { ok: false, message: '会社設定・メンバー・役職はオーナーだけが扱えます（役職には付けられません）。' }
  }
  return { ok: true, name: trimmed, capabilities: ROLE_ASSIGNABLE_CAPABILITIES.filter((cap) => picked.has(cap)) }
}

/** 役職を無効にしてよいか（その役職の人が残っていると、その人は何もできなくなるため止める） */
export function canDeactivateRole(activeMembersWithRole: number): boolean {
  return activeMembersWithRole === 0
}
