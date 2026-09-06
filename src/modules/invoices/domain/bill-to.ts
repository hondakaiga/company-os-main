/**
 * 宛名と敬称の組み立て（要件 6-5）。
 *
 * 敬称は「一番下に記載された宛名」に付ける。
 *
 *   部署あり + 担当者あり → 担当者名に敬称
 *   部署あり + 担当者なし → 部署に敬称
 *   部署なし + 担当者なし → 会社名に敬称
 */

export interface BillToInput {
  /** 会社名。必須。 */
  companyName: string
  /** 部署名。 */
  department?: string | null
  /** 担当者名。 */
  contactName?: string | null
  /** 個人宛の敬称。既定は「様」。 */
  personHonorific?: string
  /** 法人・部署宛の敬称。既定は「御中」。 */
  organizationHonorific?: string
}

export interface BillToLines {
  /** PDF に上から順に描画する行。 */
  lines: string[]
  /** 敬称が付いた行のインデックス。 */
  honorificLineIndex: number
}

const DEFAULT_PERSON_HONORIFIC = '様'
const DEFAULT_ORGANIZATION_HONORIFIC = '御中'

function isPresent(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

export function buildBillTo(input: BillToInput): BillToLines {
  const person = input.personHonorific ?? DEFAULT_PERSON_HONORIFIC
  const organization = input.organizationHonorific ?? DEFAULT_ORGANIZATION_HONORIFIC

  const company = input.companyName.trim()
  if (company === '') throw new RangeError('buildBillTo: companyName is required')

  const department = isPresent(input.department) ? input.department.trim() : null
  const contact = isPresent(input.contactName) ? input.contactName.trim() : null

  if (contact !== null) {
    // 担当者名が最下段。会社名・部署には敬称を付けない。
    const lines = department !== null ? [company, department, `${contact} ${person}`] : [company, `${contact} ${person}`]
    return { lines, honorificLineIndex: lines.length - 1 }
  }

  if (department !== null) {
    // 部署が最下段。
    const lines = [company, `${department} ${organization}`]
    return { lines, honorificLineIndex: 1 }
  }

  // 会社名のみ。
  return { lines: [`${company} ${organization}`], honorificLineIndex: 0 }
}
