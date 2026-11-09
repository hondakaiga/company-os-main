/**
 * 週の区切り（042・ADR 0029）。現場ごとに、週ごとの開始日・終了日を直す。
 *
 * 【利用者の指示 2026-11-01】
 *   「現場ごとで祝日や休日が週で変わるため週の始まりと終わりの認識が異なります。
 *    そのため現場単位で週の開始と終了を選択できるようにしたいです。
 *    実績が基本的に当日入力なので過去のも自由自在に変更できるようにしたいです。」
 *
 * 現場を選び、月を選ぶと、その月に始まる週が並ぶ。週ごとに開始日・終了日を直して保存する。
 * 終了日を変えると、次の週の開始日も一緒に動く（週と週のあいだに隙間も重なりもできない）。
 * 見られるのは組織全体を見られる人、直せるのは実績のマスタを触れる人（管理者以上）。
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { WEEKDAY_LABELS } from '@/modules/performance/domain/submission'
import { periodsInMonth, WEEK_SHIFT_LIMIT_DAYS, weekOverrideRange } from '@/modules/performance/domain/weekly'
import { listCarriers, listSites, listSiteWeekOverrides } from '@/modules/performance/repository'
import { formatYearMonth, nextYearMonth, parseYearMonth, yearMonthOfDate } from '@/modules/shared/domain/month'

import { SitePicker } from './site-picker'
import { WeekEditForm } from './week-edit-form'

export const metadata = { title: '週の区切り' }

function todayInJst(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
}

/** 'YYYY-MM-DD' → '11/3（月）' */
function shortDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${'日月火水木金土'[d.getUTCDay()]}）`
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function dayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

export default async function WeekPeriodsPage({
  searchParams,
}: {
  searchParams: Promise<{ site?: string; month?: string }>
}) {
  const context = await requireMember()
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!context.settings.performance_weekly_view) redirect('/performance/summary')
  if (!can(context.access, 'performance.view_all')) redirect('/settings/no-permission')

  const { site: siteParam, month } = await searchParams
  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const monthKey = formatYearMonth(selected)
  const canEdit = can(context.access, 'master.performance')

  const [sites, carriers] = await Promise.all([listSites(context.organizationId), listCarriers(context.organizationId)])
  const carrierLabel = new Map(carriers.map((carrier) => [carrier.id, carrier.label]))

  // 選べる現場: 有効なものを先に、キャリア → 現場名の順。無効な現場も過去の週を直すために残す
  const choices = [...sites]
    .sort((a, b) =>
      a.isActive !== b.isActive
        ? a.isActive
          ? -1
          : 1
        : (carrierLabel.get(a.carrierId) ?? '').localeCompare(carrierLabel.get(b.carrierId) ?? '', 'ja') ||
          a.name.localeCompare(b.name, 'ja'),
    )
    .map((site) => ({
      id: site.id,
      label: `${site.name}（${carrierLabel.get(site.carrierId) ?? '—'}）${site.isActive ? '' : '・無効'}`,
      ready: site.weekStart !== null,
    }))
  const site =
    sites.find((item) => item.id === siteParam) ??
    sites.find((item) => item.id === choices.find((choice) => choice.ready)?.id) ??
    sites[0]

  const overrides =
    site === undefined
      ? undefined
      : (await listSiteWeekOverrides(context.organizationId, weekOverrideRange(monthKey), site.id)).get(site.id)
  const periods = site?.weekStart == null ? [] : periodsInMonth(monthKey, site.weekStart, overrides)
  const hrefFor = (target: string): string => `/performance/weekly/periods?month=${target}${site === undefined ? '' : `&site=${site.id}`}`

  return (
    <main>
      <div className="page-head">
        <h1>週の区切り</h1>
        <Link href={`/performance/weekly?month=${monthKey}`} className="button secondary">
          週次の実績へ
        </Link>
      </div>
      <p className="muted">
        現場ごとに、週の開始日と終了日を直せます。祝日や休みで区切りが違う週だけ直してください（直していない週は「週のはじまり」の曜日どおりです）。
        過去の週も直せます。直すと、週次の実績の数字もその区切りで数え直します。
      </p>

      {site === undefined ? (
        <section className="panel">
          <p className="muted">
            まだ現場がありません。<Link href="/settings/performance">実績のマスタ</Link>で登録してください。
          </p>
        </section>
      ) : (
        <>
          <div className="week-toolbar">
            <SitePicker choices={choices} selectedId={site.id} month={monthKey} />
            <MonthSwitch selected={selected} latest={nextYearMonth(thisMonth)} hrefFor={hrefFor} />
          </div>

          <section className="panel">
            <div className="week-head">
              <h2>
                {site.name}
                <span className="muted">（{carrierLabel.get(site.carrierId) ?? '—'}）</span>
              </h2>
              <p className="week-base">
                基本:{' '}
                {site.weekStart === null ? (
                  <span className="warning">週のはじまりが未設定</span>
                ) : (
                  <strong>{WEEKDAY_LABELS[site.weekStart]}曜はじまり</strong>
                )}
                {canEdit && (
                  <>
                    {' '}・ <Link href="/settings/performance">実績のマスタで変える</Link>
                  </>
                )}
              </p>
            </div>

            {site.weekStart === null ? (
              <p className="notice" role="status">
                この現場は「週のはじまり」の曜日がまだ決まっていないため、週次の実績に出ません。
                {canEdit ? '実績のマスタで曜日を選んでください。' : '管理者に設定を依頼してください。'}
              </p>
            ) : (
              <div className="table-scroll">
                <table className="week-table">
                  <thead>
                    <tr>
                      <th>週</th>
                      <th>期間</th>
                      <th className="amount">日数</th>
                      <th>区切り</th>
                      {canEdit && <th>開始日・終了日を直す</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {periods.map((period, index) => (
                      <tr key={period.weekOf} className={period.changed ? 'week-changed' : undefined}>
                        <td className="card-title">第 {index + 1} 週</td>
                        <td className="nowrap">
                          {shortDate(period.from)} 〜 {shortDate(period.to)}
                        </td>
                        <td className="amount">{dayCount(period.from, period.to)} 日</td>
                        <td>
                          <span className={period.changed ? 'badge tone-orange' : 'badge'}>
                            {period.changed ? '直してあります' : '基本どおり'}
                          </span>
                        </td>
                        {canEdit && (
                          <td>
                            <WeekEditForm
                              siteId={site.id}
                              weekOf={period.weekOf}
                              from={period.from}
                              to={period.to}
                              changed={period.changed}
                              fromMin={addDays(period.weekOf, -WEEK_SHIFT_LIMIT_DAYS)}
                              fromMax={addDays(period.weekOf, WEEK_SHIFT_LIMIT_DAYS)}
                              toMin={addDays(period.weekOf, 6 - WEEK_SHIFT_LIMIT_DAYS)}
                              toMax={addDays(period.weekOf, 6 + WEEK_SHIFT_LIMIT_DAYS)}
                            />
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {canEdit && site.weekStart !== null && (
              <p className="hint">
                <strong>終了日を変えると、次の週の開始日も一緒に動きます</strong>（開始日を変えると、前の週の終了日も動きます）。
                週と週のあいだに隙間や重なりはできません。開始日・終了日は、基本の週から前後 {WEEK_SHIFT_LIMIT_DAYS} 日まで動かせます。
                「基本に戻す」で、その週を曜日どおりに戻します。
              </p>
            )}
          </section>
        </>
      )}
    </main>
  )
}
