/**
 * 送った明細の PDF をまとめて ZIP にする（税理士に渡す用）。ADR 0018。
 *
 * 【入れるのは「送信済み」の PDF だけ】
 *   本人に届いたものと同じファイル（保存済みの PDF）を入れる。作り直さない。
 *   下書き・送信待ち・破棄した明細は入れない（確定していない／取り消した数字を渡さない）。
 *   訂正版を送った元の明細（訂正前）も入れない。同じ人・同じ月は訂正版だけにする（038）。
 *
 * 【大きさの上限】
 *   Vercel の関数が返せる大きさ（約 4.5MB）を超えないよう、4MB で止める。
 *   明細 1 枚はおよそ 25KB なので、1 回に 150 枚ほどまで入る。
 */

import 'server-only'

import { readDocument } from '@/modules/files/documents'
import { buildZip, type ZipEntry } from '@/modules/shared/domain/zip'

import { PAYSLIP_TITLES, payslipLabel } from './domain/payslip'
import type { Payslip } from './repository'

export const ARCHIVE_MAX_BYTES = 4 * 1024 * 1024

/** ファイル名に使えない文字を除く（Windows で開けない名前にしない）。 */
export function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || '名前なし'
}

export function archiveFileName(payslip: Payslip): string {
  const month = String(payslip.month).padStart(2, '0')
  return safeFileName(
    `${payslip.year}-${month}_${PAYSLIP_TITLES[payslip.kind]}${payslip.correctsPayslipId !== null ? '（訂正）' : ''}_${payslip.recipient.name}.pdf`,
  )
}

/** 送信済みで、訂正前でないもの（訂正版を送ったら、まとめには訂正版だけを入れる。038） */
export function isArchivable(payslip: Payslip): boolean {
  return payslip.status === 'sent' && payslip.pdfFileId !== null && payslip.supersededAt === null
}

export type ArchiveResult =
  | { ok: true; bytes: Uint8Array; count: number }
  | { ok: false; message: string; status: number }

export async function buildPayslipArchive(
  organizationId: string,
  payslips: readonly Payslip[],
): Promise<ArchiveResult> {
  const targets = payslips
    .filter(isArchivable)
    .sort(
      (a, b) =>
        a.year - b.year ||
        a.month - b.month ||
        a.recipient.name.localeCompare(b.recipient.name, 'ja') ||
        PAYSLIP_TITLES[a.kind].localeCompare(PAYSLIP_TITLES[b.kind], 'ja'),
    )

  if (targets.length === 0) {
    return { ok: false, status: 404, message: '送信済みの明細がありません。' }
  }

  const entries: ZipEntry[] = []
  let total = 0
  for (const payslip of targets) {
    const stored = await readDocument(organizationId, payslip.pdfFileId!)
    if (stored === null) {
      return {
        ok: false,
        status: 500,
        message: `${payslipLabel({ kind: payslip.kind, year: payslip.year, month: payslip.month, recipientName: payslip.recipient.name })}の PDF が見つかりません。管理者に連絡してください。`,
      }
    }
    total += stored.bytes.length
    if (total > ARCHIVE_MAX_BYTES) {
      return {
        ok: false,
        status: 413,
        message: '一度にまとめられる大きさを超えました。個人・年ごとに分けてダウンロードしてください。',
      }
    }
    entries.push({
      name: archiveFileName(payslip),
      bytes: stored.bytes,
      date: payslip.sentAt !== null ? new Date(payslip.sentAt) : undefined,
    })
  }

  return { ok: true, bytes: buildZip(entries), count: entries.length }
}
