/**
 * 年末調整の計算の結果（源泉徴収簿の「年末調整」の欄と同じ並び。丸数字は欄の番号）。
 */

import type { YearEndResult } from '@/modules/payroll/domain/year-end'

const YEN = new Intl.NumberFormat('ja-JP')

function yen(value: number): string {
  return `${YEN.format(value)} 円`
}

export function YearEndResultTable({ result }: { result: YearEndResult }) {
  const rows: Array<[string, string, number, boolean?]> = [
    ['⑦', '給与・賞与の総額', result.paid],
    ['⑧', '徴収した税額', result.withheld],
    ['⑨', '給与所得控除後の給与等の金額', result.employmentIncome],
    ['⑩', '所得金額調整控除額', result.incomeAdjustment],
    ['⑪', '給与所得の金額（⑨ − ⑩）', result.afterAdjustment],
    ['⑫', '社会保険料等（給与から引いた分）', result.socialPayroll],
    ['⑬', '社会保険料（申告による分）', result.socialDeclared],
    ['⑭', '小規模企業共済等掛金', result.smallBusiness],
    ['⑮', '生命保険料の控除額', result.life.total],
    ['⑯', '地震保険料の控除額', result.earthquake],
    ['⑰', result.spouseKind === 'special' ? '配偶者特別控除額' : '配偶者控除額', result.spouseDeduction],
    ['⑱', '特定親族特別控除額', result.specificRelativeDeduction],
    ['⑲', '扶養控除額と障害者等の控除額', result.dependentDeduction + result.disabilityDeduction + result.widowDeduction + result.workingStudentDeduction],
    ['⑳', '基礎控除額', result.basic],
    ['㉑', '所得控除額の合計', result.totalDeductions, true],
    ['㉒', '課税給与所得金額（1,000 円未満切り捨て）', result.taxableIncome],
    ['㉓', '算出所得税額', result.computedTax],
    ['㉔', '住宅借入金等特別控除額', result.housingLoanApplied],
    ['㉕', '年調所得税額（㉓ − ㉔）', result.annualIncomeTax],
    ['㉖', '年調年税額（㉕ × 102.1%、100 円未満切り捨て）', result.annualTax, true],
  ]
  return (
    <div className="table-scroll">
      <table className="year-end-result">
        <tbody>
          {rows.map(([no, label, value, strong]) => (
            <tr key={no}>
              <td>{no}</td>
              <td>{strong === true ? <strong>{label}</strong> : label}</td>
              <td className="amount">{strong === true ? <strong>{yen(value)}</strong> : yen(value)}</td>
            </tr>
          ))}
          <tr>
            <td>㉗</td>
            <td>
              <strong>{result.difference < 0 ? '超過額（本人に還付）' : result.difference > 0 ? '不足額（給与から徴収）' : '過不足'}</strong>
            </td>
            <td className="amount">
              <strong>{yen(Math.abs(result.difference))}</strong>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
