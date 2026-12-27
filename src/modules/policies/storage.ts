/**
 * 社内規定の PDF の置き場（Supabase Storage の非公開バケット company-policies。054・ADR 0044）。
 *
 * 【サーバーだけが触る】
 *   規定ごとに見られる人を絞るので、バケットには会社の人向けのポリシーを作っていない。
 *   見る・置く・消すは、ここ（管理用のクライアント）からだけ行う。呼ぶ前に、見られるか・オーナーかを確かめること。
 *
 * 【アップロードは署名付き URL へ直接】
 *   Vercel の関数は 4.5MB を超える送信を受け取れない。規定の PDF はそれより大きいことがあるので、
 *   オーナーだと確かめたうえで 1 回だけ使える署名付き URL を出し、ブラウザから直接置いてもらう。
 *   置いたあと、中身が PDF か・大きさを、ここで確かめてから DB に登録する。
 */

import 'server-only'

import { createAdminClient } from '@/lib/supabase/admin'

import { looksLikePdf, POLICY_FILE_MAX_BYTES } from './domain/policy'

export const POLICY_BUCKET = 'company-policies'

/** 見るための URL の有効時間（秒）。開いたらすぐ使うので短くする */
const VIEW_TTL_SECONDS = 300

export async function createPolicyUploadUrl(path: string): Promise<string> {
  const supabase = createAdminClient()
  const { data, error } = await supabase.storage.from(POLICY_BUCKET).createSignedUploadUrl(path)
  if (error) throw new Error(`アップロードの準備に失敗しました: ${error.message}`)
  return data.signedUrl
}

/** 置かれた PDF を確かめる。問題があれば消して、理由を返す。 */
export async function verifyUploadedPolicy(path: string): Promise<{ ok: true; size: number } | { ok: false; message: string }> {
  const supabase = createAdminClient()
  const { data, error } = await supabase.storage.from(POLICY_BUCKET).download(path)
  if (error || data === null) return { ok: false, message: 'PDF が届いていません。もう一度選んでください。' }
  const bytes = new Uint8Array(await data.arrayBuffer())
  if (bytes.length === 0 || bytes.length > POLICY_FILE_MAX_BYTES || !looksLikePdf(bytes.subarray(0, 8))) {
    await removePolicyFile(path)
    return { ok: false, message: 'PDF ではないか、25MB を超えています。' }
  }
  return { ok: true, size: bytes.length }
}

export async function createPolicyViewUrl(path: string, downloadName?: string): Promise<string> {
  const supabase = createAdminClient()
  const { data, error } = await supabase.storage
    .from(POLICY_BUCKET)
    .createSignedUrl(path, VIEW_TTL_SECONDS, downloadName === undefined ? undefined : { download: downloadName })
  if (error) throw new Error(`閲覧 URL の発行に失敗しました: ${error.message}`)
  return data.signedUrl
}

/** 失敗しても例外にしない（差し替え前の PDF の片付けなど。残っても見られる経路は無い）。 */
export async function removePolicyFile(path: string): Promise<void> {
  try {
    const supabase = createAdminClient()
    await supabase.storage.from(POLICY_BUCKET).remove([path])
  } catch {
    // 片付けに失敗しても、利用者の操作は成功させる
  }
}
