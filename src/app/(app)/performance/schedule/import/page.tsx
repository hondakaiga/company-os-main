/**
 * シフト表の取り込み（049・ADR 0035）。
 *
 * スプレッドシートでコピーした表を貼ると、画面（ブラウザ）が「誰の何日が出勤か」に読み直す。
 * 表の形・記号・名前の当て方は会社ごとに違うので、推測を見せて、違うところだけ直してもらう。
 * 直した指定は会社ごとに覚える（organization_settings.performance_shift_import_preset）。
 * 取り込めるのは「シフト表を取り込む」の人（提出設定の人とオーナーにも付く）。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { serviceAccountEmail } from '@/lib/google/credentials'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listMembers } from '@/modules/members/repository'
import { EMPTY_PRESET } from '@/modules/performance/domain/shift-import'
import { listSubmissionExceptionRange, listSubmissionSettings } from '@/modules/performance/repository'
import { monthRange, nextYearMonth, previousYearMonth, yearMonthOfDate } from '@/modules/shared/domain/month'

import { ShiftImporter, type ImporterMember } from './shift-importer'
import { ShiftSheetPanel } from './shift-sheet-panel'

export const metadata = { title: 'シフト表の取り込み' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

export default async function ShiftImportPage() {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.access, 'performance.shift')) redirect('/settings/no-permission')

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  // 先月・今月・来月（カレンダーと同じ。シフトは前もって入れるので、初めは来月を選んでおく）
  const months = [previousYearMonth(thisMonth), thisMonth, nextYearMonth(thisMonth)]

  const [members, settings, exceptions] = await Promise.all([
    listMembers(context.organizationId),
    listSubmissionSettings(context.organizationId),
    listSubmissionExceptionRange(context.organizationId, {
      from: monthRange(months[0]!).from,
      to: monthRange(months[2]!).to,
    }),
  ])

  const sheet = context.settings.performance_shift_sheet
  const settingOf = new Map(settings.map((setting) => [setting.memberId, setting]))
  const importerMembers: ImporterMember[] = members
    .filter((member) => member.isActive)
    .map((member) => {
      const setting = settingOf.get(member.id)
      return {
        id: member.id,
        label: member.displayName ?? member.invitedEmail,
        displayName: member.displayName,
        displayNameKana: member.displayNameKana,
        employeeCode: member.employeeCode,
        submission: setting === undefined ? 'none' : !setting.isRequired ? 'excluded' : setting.usesSchedule ? 'schedule' : 'weekday',
      }
    })

  // 取り込むと消える「メモ付きの予定」（例: 承認した希望休）を、確認の画面で知らせるため
  const notes = exceptions
    .filter((item) => item.note !== null && item.note.trim() !== '')
    .map((item) => ({ memberId: item.memberId, workDate: item.workDate, note: item.note!, isRequired: item.isRequired }))

  return (
    <main>
      <div className="page-head">
        <h1>シフト表の取り込み</h1>
        <Link href="/performance/schedule" className="button secondary">
          カレンダーに戻る
        </Link>
      </div>

      <p className="muted">
        スプレッドシート（Google スプレッドシート・Excel など）のシフト表をコピーして貼る（または登録したスプレッドシートから読み込む）と、
        1 か月ぶんの出勤予定（カレンダー）をまとめて入れます。表に載っている人のその月の予定は、
        表のとおりに置き換わります（空欄の日は休み）。表に載っていない人の予定には触りません。承認した希望休の日は、表で出勤になっていても休みのまま残ります。
      </p>

      <ShiftSheetPanel
        key={sheet === null ? 'none' : `${sheet.spreadsheet_id}|${sheet.sheet_name ?? ''}|${sheet.leave_symbol}`}
        source={
          sheet === null
            ? null
            : { spreadsheetId: sheet.spreadsheet_id, sheetName: sheet.sheet_name, leaveSymbol: sheet.leave_symbol }
        }
        serviceAccountEmail={serviceAccountEmail()}
      />

      <ShiftImporter
        months={months}
        initialMonthIndex={2}
        members={importerMembers}
        notes={notes}
        preset={context.settings.performance_shift_import_preset ?? EMPTY_PRESET}
        sheetLinked={sheet !== null}
      />
    </main>
  )
}
