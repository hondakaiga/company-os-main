/**
 * 給与明細の「集計・納付」（管理者だけ。2026-10-26）。
 *
 * 支払日がその月の、送信済みの明細から:
 *   1. 月の集計（給与・賞与・業務委託ごと）
 *   2. 源泉所得税の納付（所得税徴収高計算書に写す数字と期限）
 *   3. 住民税（特別徴収）の納付一覧（市区町村ごと）
 *   4. 給与仕訳（会計ソフトに取り込む CSV）
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'

import { MonthSwitch } from '@/components/month-switch'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { summarizeByKind } from '@/modules/payroll/domain/totals'
import { loadPayrollTotals } from '@/modules/payroll/totals'
import { PAYSLIP_TITLES } from '@/modules/payslips/domain/payslip'
import { formatYearMonth, parseYearMonth, todayInJst, yearMonthOfDate, type YearMonth } from '@/modules/shared/domain/month'

import { PayslipTabs } from '../payslip-tabs'

export const metadata = { title: '給与明細（集計・納付）' }

const YEN = new Intl.NumberFormat('ja-JP')

function yen(value: number): string {
  return `${YEN.format(value)} 円`
}

function dateText(value: string): string {
  const [year, month, day] = value.split('-')
  return `${Number(year)}年${Number(month)}月${Number(day)}日`
}

function periodText(period: { from: YearMonth; to: YearMonth }): string {
  const { from, to } = period
  if (from.year === to.year && from.month === to.month) return `${from.year}年${from.month}月`
  return from.year === to.year
    ? `${from.year}年${from.month}月〜${to.month}月`
    : `${from.year}年${from.month}月〜${to.year}年${to.month}月`
}

export default async function PayslipTotalsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { month } = await searchParams
  const context = await requireMember()
  if (!context.settings.payslip_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'payslip.manage')) redirect('/settings/no-permission')

  const thisMonth = yearMonthOfDate(todayInJst()) ?? { year: 2026, month: 1 }
  const selected = parseYearMonth(month) ?? thisMonth
  const key = formatYearMonth(selected)
  const totals = await loadPayrollTotals(context.organizationId, context.settings, selected)
  const byKind = summarizeByKind(totals.slips)
  const { withholding, resident } = totals
  const withholdingSpecial = context.settings.payroll_withholding_special_due
  const residentSpecial = context.settings.payroll_resident_special_due
  const csv = (type: string): string => `/payslips/totals/csv?month=${key}&type=${type}`

  return (
    <main>
      <div className="page-head">
        <h1>給与明細</h1>
        <Link href="/payslips/new" className="button">
          明細を作る
        </Link>
      </div>

      <PayslipTabs current="totals" />

      <MonthSwitch selected={selected} latest={thisMonth} hrefFor={(value) => `/payslips/totals?month=${value}`} />

      <p className="muted">
        支払日が {selected.year}年{selected.month}月の、送信済みの明細から出しています（作りかけ・送信待ちの明細と、訂正版を送った元の明細は入れていません）。
      </p>

      <section className="panel">
        <h2>{selected.month}月に支払った額</h2>
        {byKind.length === 0 ? (
          <p className="muted">この月に支払った、送信済みの明細はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>種類</th>
                  <th className="amount">人数</th>
                  <th className="amount">支給合計</th>
                  <th className="amount">社会保険料等</th>
                  <th className="amount">所得税</th>
                  <th className="amount">住民税</th>
                  <th className="amount">そのほかの控除</th>
                  <th className="amount">差引支給額</th>
                </tr>
              </thead>
              <tbody>
                {byKind.map((row) => (
                  <tr key={row.kind}>
                    <td>{PAYSLIP_TITLES[row.kind]}</td>
                    <td className="amount">{row.people} 人</td>
                    <td className="amount">{yen(row.gross)}</td>
                    <td className="amount">{yen(row.social)}</td>
                    <td className="amount">{yen(row.incomeTax)}</td>
                    <td className="amount">{yen(row.residentTax)}</td>
                    <td className="amount">{yen(row.other)}</td>
                    <td className="amount">{yen(row.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>源泉所得税の納付</h2>
        <p className="muted">
          {withholdingSpecial
            ? `納期の特例を受けているため、${periodText(withholding.period)}に支払った分をまとめて納めます。`
            : `${selected.month}月に支払った分を、翌月 10 日までに納めます。`}
          税務署から届く納付書（給与所得・退職所得等の所得税徴収高計算書）に写してください。
        </p>
        <dl className="kv">
          <dt>納める期限</dt>
          <dd>
            <strong>{dateText(withholding.due)}</strong>（土日祝日なら翌営業日）
          </dd>
        </dl>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>区分</th>
                <th className="amount">人員</th>
                <th className="amount">支給額</th>
                <th className="amount">税額</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>俸給・給料等</td>
                <td className="amount">{withholding.summary.salary.people} 人</td>
                <td className="amount">{yen(withholding.summary.salary.paid)}</td>
                <td className="amount">{yen(withholding.summary.salary.tax)}</td>
              </tr>
              <tr>
                <td>賞与</td>
                <td className="amount">{withholding.summary.bonus.people} 人</td>
                <td className="amount">{yen(withholding.summary.bonus.paid)}</td>
                <td className="amount">{yen(withholding.summary.bonus.tax)}</td>
              </tr>
              {withholding.summary.yearEndCollect > 0 && (
                <tr>
                  <td colSpan={3}>年末調整による不足税額</td>
                  <td className="amount">{yen(withholding.summary.yearEndCollect)}</td>
                </tr>
              )}
              {withholding.summary.yearEndRefund > 0 && (
                <tr>
                  <td colSpan={3}>年末調整による超過税額（差し引く）</td>
                  <td className="amount">−{yen(withholding.summary.yearEndRefund)}</td>
                </tr>
              )}
              <tr>
                <th colSpan={3}>納める額（本税）</th>
                <th className="amount">{yen(Math.max(0, withholding.summary.employmentDue))}</th>
              </tr>
            </tbody>
          </table>
        </div>
        {withholding.summary.employmentDue < 0 && (
          <p className="notice">
            年末調整で返す額が、この期間に預かった所得税より多くなっています（{yen(-withholding.summary.employmentDue)}）。
            翌月以降に預かる所得税から順に差し引いて返してください。返しきれないときは、税務署に「源泉所得税及び復興特別所得税の年末調整過納額還付請求書」を出します。
          </p>
        )}
        <p className="hint">
          支給額は所得税の対象の支給（非課税の通勤手当などを除く）です。人員は実際の人数（同じ人に 2 回払っても 1 人）です。
        </p>

        {withholding.contract.people > 0 && (
          <>
            <h3>業務委託の報酬から預かった源泉所得税</h3>
            <p className="muted">
              報酬・料金等の所得税徴収高計算書で、{selected.month}月に支払った分を <strong>{dateText(withholding.contractDue)}</strong> までに納めます
              {withholdingSpecial ? '（納期の特例の対象は、弁護士・税理士・司法書士などへの報酬だけです）' : ''}。
            </p>
            <dl className="kv">
              <dt>人員</dt>
              <dd>{withholding.contract.people} 人</dd>
              <dt>支払った報酬（税抜）</dt>
              <dd>{yen(withholding.contract.paid)}</dd>
              <dt>源泉徴収した税額</dt>
              <dd>{yen(withholding.contract.tax)}</dd>
            </dl>
          </>
        )}
        <p>
          <a className="button secondary" href={csv('withholding')}>
            源泉所得税の集計（CSV）
          </a>
        </p>
      </section>

      <section className="panel">
        <h2>住民税（特別徴収）の納付一覧</h2>
        <p className="muted">
          {residentSpecial
            ? `納期の特例を受けているため、${periodText(resident.period)}に支払った分をまとめて納めます。`
            : `${selected.month}月の給与から引いた分を、翌月 10 日までに市区町村ごとに納めます。`}
          市区町村から届く納入書に写してください。
        </p>
        <dl className="kv">
          <dt>納める期限</dt>
          <dd>
            <strong>{dateText(resident.due)}</strong>（土日祝日なら翌営業日）
          </dd>
        </dl>
        {resident.cities.length === 0 ? (
          <p className="muted">この期間に住民税を引いた明細はありません。</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>市区町村</th>
                  <th>人</th>
                  <th className="amount">額</th>
                </tr>
              </thead>
              <tbody>
                {resident.cities.map((city) =>
                  city.people.map((person, index) => (
                    <tr key={`${city.city ?? 'none'}-${person.memberId}`}>
                      {index === 0 && (
                        <td rowSpan={city.people.length}>
                          {city.city ?? '未登録'}
                          <br />
                          <strong>{yen(city.total)}</strong>
                        </td>
                      )}
                      <td>{person.name}</td>
                      <td className="amount">{yen(person.amount)}</td>
                    </tr>
                  )),
                )}
                <tr>
                  <th colSpan={2}>合計</th>
                  <th className="amount">{yen(resident.cities.reduce((acc, city) => acc + city.total, 0))}</th>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        {resident.cities.some((city) => city.city === null) && (
          <p className="notice">
            納付先の市区町村が未登録の人がいます。給与明細 →「個人」の給与の設定で「住民税の納付先（市区町村）」を入れてください。
          </p>
        )}
        <p>
          <a className="button secondary" href={csv('resident')}>
            住民税の納付一覧（CSV）
          </a>
        </p>
      </section>

      <section className="panel">
        <h2>給与仕訳</h2>
        <p className="muted">
          支払日・種類ごとに 1 つの仕訳にまとめています。勘定科目の名前は 会社設定 →「給与」の「納付と仕訳」で変えられます。
          会社が負担する社会保険料（法定福利費）は明細に無いため、入っていません。
        </p>
        {totals.journal.length === 0 ? (
          <p className="muted">この月に支払った、送信済みの明細はありません。</p>
        ) : (
          <>
            {totals.journal.map((entry) => (
              <div key={entry.no} className="table-scroll">
                <table>
                  <caption>
                    {dateText(entry.date)}　{entry.memo}
                  </caption>
                  <thead>
                    <tr>
                      <th>借方</th>
                      <th className="amount">金額</th>
                      <th>貸方</th>
                      <th className="amount">金額</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({
                      length: Math.max(
                        entry.lines.filter((line) => line.side === 'debit').length,
                        entry.lines.filter((line) => line.side === 'credit').length,
                      ),
                    }).map((_, index) => {
                      const debit = entry.lines.filter((line) => line.side === 'debit')[index]
                      const credit = entry.lines.filter((line) => line.side === 'credit')[index]
                      return (
                        <tr key={index}>
                          <td>{debit === undefined ? '' : `${debit.account}${debit.sub !== '' ? `（${debit.sub}）` : ''}`}</td>
                          <td className="amount">{debit === undefined ? '' : yen(debit.amount)}</td>
                          <td>{credit === undefined ? '' : `${credit.account}${credit.sub !== '' ? `（${credit.sub}）` : ''}`}</td>
                          <td className="amount">{credit === undefined ? '' : yen(credit.amount)}</td>
                        </tr>
                      )
                    })}
                    <tr>
                      <th>合計</th>
                      <th className="amount">{yen(entry.debitTotal)}</th>
                      <th>合計</th>
                      <th className="amount">{yen(entry.creditTotal)}</th>
                    </tr>
                  </tbody>
                </table>
              </div>
            ))}
            <p>
              <a className="button" href={csv('journal')}>
                給与仕訳（CSV）をダウンロード
              </a>
            </p>
            <p className="hint">
              列は「伝票番号・日付・借方勘定科目・借方補助科目・借方金額・貸方勘定科目・貸方補助科目・貸方金額・摘要」です。
              同じ伝票番号の行が 1 つの仕訳（複合仕訳）です。会計ソフトの取り込みの画面で、列を合わせてください。
            </p>
          </>
        )}
      </section>
    </main>
  )
}
