/**
 * 給与計算に使う法定の料率・税額表（純粋なデータ）。ADR 0018。
 *
 * 【会社固有の値ではない】
 *   ここにあるのは法令・告示・協会けんぽの公表値で、どの会社でも同じ。
 *   会社ごとに違うのは「どの都道府県か」「健康保険組合の料率」「事業の種類」で、
 *   それは organization_settings（payroll_*）で選ぶ。
 *
 * 【料率は期間つきで持つ。期間外は計算しない】
 *   料率は毎年 3 月（健康保険・介護）・4 月（雇用保険・子ども・子育て支援金）・
 *   1 月（所得税）に変わる。登録していない期間の明細を、古い料率で黙って
 *   計算すると誤った控除になる。期間外は「料率が未登録」として止め、手入力に戻す。
 *   新しい年度の公表値が出たら、ここに 1 行足す（docs/operations.md 3-10）。
 *
 * 【率の単位】
 *   すべて「10 万分率」（1 = 0.001%）の整数で持つ。9.85% は 9850、5/1,000 は 500。
 *   浮動小数点を使わずに計算するため（CLAUDE.md 2-4）。
 *
 * 出典（2026-10-23 に確認）
 *   - 協会けんぽ「令和8年度 都道府県単位保険料率」
 *     https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/rate_prefectures/r08
 *   - 協会けんぽ「令和8年3月分（4月納付分）からの保険料額表（東京都）」
 *     https://www.kyoukaikenpo.or.jp/assets/R8_13tokyo.pdf
 *   - 厚生労働省 労働局「令和8年度の雇用保険料率について」
 *   - 国税庁「令和8年分 / 令和9年分 源泉徴収税額表」電子計算機等を使用して
 *     源泉徴収税額を計算する方法を定める財務省告示（data/18.pdf）
 */

/** 'YYYY-MM' を比べやすい整数（年 × 12 + 月 − 1）にする。 */
export function monthIndex(year: number, month: number): number {
  return year * 12 + (month - 1)
}

// ---------------------------------------------------------------------------
// 都道府県（協会けんぽの支部）
// ---------------------------------------------------------------------------

export const PREFECTURES = [
  ['hokkaido', '北海道'],
  ['aomori', '青森県'],
  ['iwate', '岩手県'],
  ['miyagi', '宮城県'],
  ['akita', '秋田県'],
  ['yamagata', '山形県'],
  ['fukushima', '福島県'],
  ['ibaraki', '茨城県'],
  ['tochigi', '栃木県'],
  ['gunma', '群馬県'],
  ['saitama', '埼玉県'],
  ['chiba', '千葉県'],
  ['tokyo', '東京都'],
  ['kanagawa', '神奈川県'],
  ['niigata', '新潟県'],
  ['toyama', '富山県'],
  ['ishikawa', '石川県'],
  ['fukui', '福井県'],
  ['yamanashi', '山梨県'],
  ['nagano', '長野県'],
  ['gifu', '岐阜県'],
  ['shizuoka', '静岡県'],
  ['aichi', '愛知県'],
  ['mie', '三重県'],
  ['shiga', '滋賀県'],
  ['kyoto', '京都府'],
  ['osaka', '大阪府'],
  ['hyogo', '兵庫県'],
  ['nara', '奈良県'],
  ['wakayama', '和歌山県'],
  ['tottori', '鳥取県'],
  ['shimane', '島根県'],
  ['okayama', '岡山県'],
  ['hiroshima', '広島県'],
  ['yamaguchi', '山口県'],
  ['tokushima', '徳島県'],
  ['kagawa', '香川県'],
  ['ehime', '愛媛県'],
  ['kochi', '高知県'],
  ['fukuoka', '福岡県'],
  ['saga', '佐賀県'],
  ['nagasaki', '長崎県'],
  ['kumamoto', '熊本県'],
  ['oita', '大分県'],
  ['miyazaki', '宮崎県'],
  ['kagoshima', '鹿児島県'],
  ['okinawa', '沖縄県'],
] as const

export type Prefecture = (typeof PREFECTURES)[number][0]

export const PREFECTURE_CODES = PREFECTURES.map(([code]) => code) as unknown as readonly [
  Prefecture,
  ...Prefecture[],
]

export function isPrefecture(value: unknown): value is Prefecture {
  return typeof value === 'string' && PREFECTURES.some(([code]) => code === value)
}

export const PREFECTURE_LABELS: Record<Prefecture, string> = Object.fromEntries(
  PREFECTURES.map(([code, label]) => [code, label]),
) as Record<Prefecture, string>

// ---------------------------------------------------------------------------
// 健康保険・介護保険・子ども・子育て支援金（保険料の対象月で選ぶ）
// ---------------------------------------------------------------------------

interface Period {
  /** 適用する最初の保険料の対象月 */
  from: { year: number; month: number }
  /** 適用する最後の保険料の対象月 */
  to: { year: number; month: number }
}

/** 協会けんぽの健康保険料率（全額。10 万分率）。令和8年3月分〜令和9年2月分。 */
export const KYOKAI_HEALTH_RATES: ReadonlyArray<Period & { rates: Record<Prefecture, number> }> = [
  {
    from: { year: 2026, month: 3 },
    to: { year: 2027, month: 2 },
    rates: {
      hokkaido: 10280,
      aomori: 9850,
      iwate: 9510,
      miyagi: 10100,
      akita: 10010,
      yamagata: 9750,
      fukushima: 9500,
      ibaraki: 9520,
      tochigi: 9820,
      gunma: 9680,
      saitama: 9670,
      chiba: 9730,
      tokyo: 9850,
      kanagawa: 9920,
      niigata: 9210,
      toyama: 9590,
      ishikawa: 9700,
      fukui: 9710,
      yamanashi: 9550,
      nagano: 9630,
      gifu: 9800,
      shizuoka: 9610,
      aichi: 9930,
      mie: 9770,
      shiga: 9880,
      kyoto: 9890,
      osaka: 10130,
      hyogo: 10120,
      nara: 9910,
      wakayama: 10060,
      tottori: 9860,
      shimane: 9940,
      okayama: 10050,
      hiroshima: 9780,
      yamaguchi: 10150,
      tokushima: 10240,
      kagawa: 10020,
      ehime: 9980,
      kochi: 10050,
      fukuoka: 10110,
      saga: 10550,
      nagasaki: 10060,
      kumamoto: 10080,
      oita: 10080,
      miyazaki: 9770,
      kagoshima: 10130,
      okinawa: 9440,
    },
  },
]

/** 協会けんぽの介護保険料率（全額。全国一律）。40〜64 歳が対象。 */
export const KYOKAI_CARE_RATES: ReadonlyArray<Period & { rate: number }> = [
  { from: { year: 2026, month: 3 }, to: { year: 2027, month: 2 }, rate: 1620 },
]

/**
 * 子ども・子育て支援金率（全額。全国一律）。令和8年4月分（5月納付分）から。
 * 健康保険組合も同じ率（国が一律に定める）。
 */
export const CHILD_SUPPORT_RATES: ReadonlyArray<Period & { rate: number }> = [
  { from: { year: 2026, month: 4 }, to: { year: 2027, month: 3 }, rate: 230 },
]

/** 子ども・子育て支援金が始まる前の月（この月より前は 0 として扱い、未登録扱いにしない）。 */
export const CHILD_SUPPORT_START = { year: 2026, month: 4 } as const

/** 厚生年金保険料率（全額）。平成29年9月分から 18.3% で固定。 */
export const PENSION_RATE = 18300

// ---------------------------------------------------------------------------
// 標準報酬月額（健康保険 50 等級。厚生年金は 88,000〜650,000 に収める）
// ---------------------------------------------------------------------------

/**
 * [標準報酬月額, 報酬月額の下限（以上）]。1 等級は下限なし。
 * 協会けんぽの保険料額表（令和8年3月分〜）のとおり。
 */
export const HEALTH_GRADES: ReadonlyArray<readonly [number, number]> = [
  [58000, 0],
  [68000, 63000],
  [78000, 73000],
  [88000, 83000],
  [98000, 93000],
  [104000, 101000],
  [110000, 107000],
  [118000, 114000],
  [126000, 122000],
  [134000, 130000],
  [142000, 138000],
  [150000, 146000],
  [160000, 155000],
  [170000, 165000],
  [180000, 175000],
  [190000, 185000],
  [200000, 195000],
  [220000, 210000],
  [240000, 230000],
  [260000, 250000],
  [280000, 270000],
  [300000, 290000],
  [320000, 310000],
  [340000, 330000],
  [360000, 350000],
  [380000, 370000],
  [410000, 395000],
  [440000, 425000],
  [470000, 455000],
  [500000, 485000],
  [530000, 515000],
  [560000, 545000],
  [590000, 575000],
  [620000, 605000],
  [650000, 635000],
  [680000, 665000],
  [710000, 695000],
  [750000, 730000],
  [790000, 770000],
  [830000, 810000],
  [880000, 855000],
  [930000, 905000],
  [980000, 955000],
  [1030000, 1005000],
  [1090000, 1055000],
  [1150000, 1115000],
  [1210000, 1175000],
  [1270000, 1235000],
  [1330000, 1295000],
  [1390000, 1355000],
]

export const STANDARD_MONTHLY_VALUES: readonly number[] = HEALTH_GRADES.map(([value]) => value)

export const PENSION_STANDARD_MIN = 88000
export const PENSION_STANDARD_MAX = 650000

// ---------------------------------------------------------------------------
// 雇用保険（労働者負担。賃金の締めの月が属する年度で選ぶ）
// ---------------------------------------------------------------------------

export const EMPLOYMENT_BUSINESSES = ['general', 'agriculture', 'construction'] as const
export type EmploymentBusiness = (typeof EMPLOYMENT_BUSINESSES)[number]

export const EMPLOYMENT_BUSINESS_LABELS: Record<EmploymentBusiness, string> = {
  general: '一般の事業',
  agriculture: '農林水産・清酒製造の事業',
  construction: '建設の事業',
}

/** 年度（4 月〜翌 3 月）ごとの労働者負担率（10 万分率）。令和8年度。 */
export const EMPLOYMENT_RATES: ReadonlyArray<{
  fiscalYear: number
  rates: Record<EmploymentBusiness, number>
}> = [{ fiscalYear: 2026, rates: { general: 500, agriculture: 600, construction: 600 } }]

/**
 * 雇用保険の事業主負担率（10 万分率）。年度ごと（041。会社負担の見込みに使う）。
 * 令和8年度: 一般 8.5/1000・農林水産・清酒製造 9.5/1000・建設 10.5/1000（厚生労働省 令和8年3月公表）
 */
export const EMPLOYMENT_EMPLOYER_RATES: ReadonlyArray<{
  fiscalYear: number
  rates: Record<EmploymentBusiness, number>
}> = [{ fiscalYear: 2026, rates: { general: 850, agriculture: 950, construction: 1050 } }]

/** 子ども・子育て拠出金率（会社だけが負担。厚生年金の標準報酬月額・標準賞与額にかける）。0.36%（令和8年度） */
export const CHILD_CONTRIBUTION_RATE = 360

/** 一般拠出金率（石綿健康被害救済。会社だけが負担。労働保険と一緒に納める）。0.02/1000 */
export const GENERAL_CONTRIBUTION_RATE = 2

// ---------------------------------------------------------------------------
// 所得税（月額表の甲欄。電子計算機等を使用して計算する方法 = 財務省告示）
// 支払日の年で選ぶ。
// ---------------------------------------------------------------------------

export interface WithholdingTable {
  year: number
  /** 給与所得控除: [A の上限（以下）, 式]。最後の行は上限なし（Infinity）。 */
  employmentDeduction: ReadonlyArray<
    readonly [number, { fixed: number } | { percent: number; plus: number }]
  >
  /** 基礎控除: [A の上限（以下）, 額] */
  basicDeduction: ReadonlyArray<readonly [number, number]>
  /** 配偶者（特別）控除・扶養控除等の 1 人あたりの月額 */
  perDependent: number
  /** 税額: [B の上限（以下）, 率（10 万分率）, 差し引く額] */
  brackets: ReadonlyArray<readonly [number, number, number]>
}

const BRACKETS_SINCE_2026: WithholdingTable['brackets'] = [
  [162500, 5105, 0],
  [275000, 10210, 8296],
  [579166, 20420, 36374],
  [750000, 23483, 54113],
  [1500000, 33693, 130688],
  [3333333, 40840, 237893],
  [Infinity, 45945, 408061],
]

export const WITHHOLDING_TABLES: readonly WithholdingTable[] = [
  {
    year: 2026,
    employmentDeduction: [
      [158333, { fixed: 54167 }],
      [299999, { percent: 30, plus: 6667 }],
      [549999, { percent: 20, plus: 36667 }],
      [708330, { percent: 10, plus: 91667 }],
      [Infinity, { fixed: 162500 }],
    ],
    basicDeduction: [
      [2120833, 48334],
      [2162499, 40000],
      [2204166, 26667],
      [2245833, 13334],
      [Infinity, 0],
    ],
    perDependent: 31667,
    brackets: BRACKETS_SINCE_2026,
  },
  {
    // 令和9年分。令和8年度税制改正（基礎控除の引上げ等）を反映。
    // 防衛特別所得税 1% ＋ 復興特別所得税 1.1% で合計 2.1% は変わらないため、算式は同じ。
    year: 2027,
    employmentDeduction: [
      [169444, { fixed: 57500 }],
      [299999, { percent: 30, plus: 6667 }],
      [549999, { percent: 20, plus: 36667 }],
      [708330, { percent: 10, plus: 91667 }],
      [Infinity, { fixed: 162500 }],
    ],
    basicDeduction: [
      [2120833, 51667],
      [2162499, 40000],
      [2204166, 26667],
      [2245833, 13334],
      [Infinity, 0],
    ],
    perDependent: 31667,
    brackets: BRACKETS_SINCE_2026,
  },
]

// ---------------------------------------------------------------------------
// 所得税（日額表の丙欄。日雇い・2 か月以内の短期の雇用。2026-10-26）
//   丙欄には「電子計算機等による計算」の式が無いため、表そのものを持つ。
//   出典: 国税庁「令和8年分 源泉徴収税額表」日額表（印刷頁 8〜14）
//         https://www.nta.go.jp/publication/pamph/gensen/zeigakuhyo2026/data/08-14.pdf
//   PDF と Excel 版（08-14.xls）の 205 行を全行突き合わせて一致を確かめた（2026-10-26）。
//   キーは「その日の社会保険料等控除後の給与等の金額」。3,500 円未満は 0 円。
// ---------------------------------------------------------------------------

export interface HeiDailyTable {
  year: number
  /** 3,500 円以上 24,000 円未満を 100 円刻みにした税額（205 個。先頭が 3,500 円以上 3,600 円未満） */
  steps: readonly number[]
  /** 24,000 円以上: [基準額, その金額ちょうどの税額, 基準額を超える部分の率（10 万分率）]。下から順 */
  over: ReadonlyArray<readonly [number, number, number]>
}

export const HEI_DAILY_TABLES: readonly HeiDailyTable[] = [
  {
    year: 2026,
    steps: [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 1, 5, 8, 12, 15, 19, 22, 26, 29, 33, 36, 40, 43, 47, 51, 55, 58,
    62, 65, 69, 72, 76, 79, 83, 86, 90, 93, 98, 101, 105, 108, 112, 115, 119, 122, 126, 129,
    133, 136, 140, 144, 149, 153, 157, 161, 165, 169, 173, 177, 181, 185, 189, 193, 198, 202, 206, 210,
    214, 218, 222, 226, 230, 234, 238, 242, 247, 251, 255, 259, 263, 267, 271, 275, 279, 283, 287, 292,
    296, 300, 304, 308, 312, 316, 320, 324, 328, 332, 336, 341, 345, 349, 353, 357, 361, 365, 369, 373,
    378, 386, 395, 403, 411, 419, 427, 435, 444, 452, 460, 468, 476, 484, 493, 501, 509, 517, 525, 533,
    542, 550, 558, 566, 574, 582, 591, 599, 607, 615, 623, 631, 640, 648, 656, 664, 672, 681, 689, 697,
    705, 713, 721, 730, 738,
    ],
    over: [
      [24000, 746, 10210],
      [26500, 1001, 20420],
      [32500, 2226, 25525],
      [57500, 8608, 33693],
      [116500, 28486, 40840],
    ],
  },
]

// ---------------------------------------------------------------------------
// 年末調整（年ごと。2026-10-26）
//   出典: 国税庁「令和8年分 年末調整のしかた」（令和8年7月1日現在の法令）
//         102.pdf（変わった点）・114.pdf（給与所得控除後の金額の表）・115.pdf（速算表・控除額の表）・
//         204.pdf（電子計算機等による年末調整）、タックスアンサー No.1199（基礎控除）
//   令和8年分は、令和7年度と令和8年度の税制改正の両方が入る（令和8年12月1日施行）。
//   年末調整の年分ごとに表を持ち、無い年分は計算しない。
// ---------------------------------------------------------------------------

export interface YearEndTable {
  year: number
  /** 給与所得控除後の金額: A がこれ未満なら 0 円、以上 2,191,000 円未満は A − minimumDeduction */
  zeroBelow: number
  minimumDeduction: number
  /** 2,191,000〜2,199,999 円の特別な行: [A の下限（以上）, 給与所得控除後の金額]（下から順） */
  specialRows: ReadonlyArray<readonly [number, number]>
  /** 基礎控除: [合計所得金額の上限（以下）, 額] */
  basic: ReadonlyArray<readonly [number, number]>
  /** 扶養親族・同一生計配偶者・ひとり親の子の合計所得金額の上限（以下） */
  dependentIncomeMax: number
  /** 配偶者特別控除: [配偶者の合計所得金額の上限（以下）, 本人 900 万円以下, 950 万円以下, 1,000 万円以下] */
  spouseSpecial: ReadonlyArray<readonly [number, number, number, number]>
  /** 特定親族特別控除: [特定親族の合計所得金額の上限（以下）, 額] */
  specificRelative: ReadonlyArray<readonly [number, number]>
  /** 勤労学生の合計所得金額の上限（以下） */
  workingStudentMax: number
  /** 23 歳未満の扶養親族がいる人の新生命保険料の特例（上限 6 万円）があるか */
  lifeChildSpecial: boolean
  /** 年の途中で退職したパートなどを年末調整する給与の総額の上限（以下） */
  retireeAdjustMax: number
}

export const YEAR_END_TABLES: readonly YearEndTable[] = [
  {
    year: 2026,
    zeroBelow: 741000,
    minimumDeduction: 740000,
    specialRows: [
      [2191000, 1451000],
      [2193000, 1453000],
      [2196000, 1456000],
    ],
    basic: [
      [4890000, 1040000],
      [6550000, 670000],
      [23500000, 620000],
      [24000000, 480000],
      [24500000, 320000],
      [25000000, 160000],
      [Infinity, 0],
    ],
    dependentIncomeMax: 620000,
    spouseSpecial: [
      [950000, 380000, 260000, 130000],
      [1000000, 360000, 240000, 120000],
      [1050000, 310000, 210000, 110000],
      [1100000, 260000, 180000, 90000],
      [1150000, 210000, 140000, 70000],
      [1200000, 160000, 110000, 60000],
      [1250000, 110000, 80000, 40000],
      [1300000, 60000, 40000, 20000],
      [1330000, 30000, 20000, 10000],
    ],
    specificRelative: [
      [850000, 630000],
      [900000, 610000],
      [950000, 510000],
      [1000000, 410000],
      [1050000, 310000],
      [1100000, 210000],
      [1150000, 110000],
      [1200000, 60000],
      [1230000, 30000],
    ],
    workingStudentMax: 890000,
    lifeChildSpecial: true,
    retireeAdjustMax: 1360000,
  },
]

/** 月額表の乙欄のうち、自動で出せる範囲（社会保険料等控除後の金額がこれ未満なら 3.063%）。 */
export const OTSU_SIMPLE_LIMIT = 105000
export const OTSU_SIMPLE_RATE = 3063

// ---------------------------------------------------------------------------
// 業務委託（報酬・料金等の源泉徴収）
// ---------------------------------------------------------------------------

export const CONTRACT_WITHHOLDINGS = ['none', 'fee', 'salesperson'] as const
export type ContractWithholding = (typeof CONTRACT_WITHHOLDINGS)[number]

export const CONTRACT_WITHHOLDING_LABELS: Record<ContractWithholding, string> = {
  none: '源泉徴収しない',
  fee: '報酬・料金（10.21%、100万円を超える部分は 20.42%）',
  salesperson: '外交員報酬（12万円を引いた残りの 10.21%）',
}

/** 報酬・料金: 100 万円までの率と、超える部分の率（10 万分率） */
export const FEE_RATE = 10210
export const FEE_HIGH_RATE = 20420
export const FEE_THRESHOLD = 1000000
/** 外交員報酬: 1 か月あたり差し引く額 */
export const SALESPERSON_DEDUCTION = 120000

// ---------------------------------------------------------------------------
// 通勤手当の非課税限度額（1 か月あたり）
//   出典（2026-10-25 に確認）
//   - 国税庁「通勤手当の非課税限度額の改正について」（令和7年4月1日以後に支払われるべき通勤手当）
//     https://www.nta.go.jp/users/gensen/2025tsukin/index.htm
//   - 国税庁「令和8年4月1日以後の通勤手当の非課税限度額」（65km 以上の区分と駐車場料金の加算）
//     https://www.nta.go.jp/users/gensen/2026tsukin/index.htm
//   支払うべき日（支払日）で表を選ぶ。表の前の日付の支払は計算しない。
// ---------------------------------------------------------------------------

/** 交通機関（電車・バス・有料道路）を使う人、併用する人の上限 */
export const COMMUTE_TOTAL_MAX = 150000

export interface CommuteVehicleTable {
  /** この日以後に支払われるべき通勤手当に使う（'YYYY-MM-DD'） */
  from: string
  /** [片道距離（km）の下限, 限度額]。下限の大きい順。2km 未満は全額課税（0） */
  bands: ReadonlyArray<readonly [number, number]>
  /** 一定の駐車場の料金を足せる上限（無ければ 0） */
  parkingMax: number
}

export const COMMUTE_VEHICLE_TABLES: readonly CommuteVehicleTable[] = [
  {
    from: '2025-04-01',
    bands: [
      [55, 38700],
      [45, 32300],
      [35, 25900],
      [25, 19700],
      [15, 13500],
      [10, 7300],
      [2, 4200],
    ],
    parkingMax: 0,
  },
  {
    from: '2026-04-01',
    bands: [
      [95, 66400],
      [85, 59600],
      [75, 52700],
      [65, 45700],
      [55, 38700],
      [45, 32300],
      [35, 25900],
      [25, 19700],
      [15, 13500],
      [10, 7300],
      [2, 4200],
    ],
    parkingMax: 5000,
  },
]

// ---------------------------------------------------------------------------
// 非居住者の給与（国内源泉所得）の源泉徴収税率 20.42%
// ---------------------------------------------------------------------------

export const NON_RESIDENT_RATE = 20420

// ---------------------------------------------------------------------------
// 賞与
//
//   【社会保険】標準賞与額 = 賞与の額の 1,000 円未満を切り捨てた額
//     健康保険（介護保険・子ども・子育て支援金も同じ額に）: 年度（4 月〜翌 3 月）の累計 573 万円まで
//     厚生年金: 1 か月（同じ月に払った賞与の合計）150 万円まで
//     出典（2026-10-25 に確認）: 日本年金機構「賞与支払届」、協会けんぽ「賞与の保険料」
//
//   【所得税】賞与に対する源泉徴収税額の算出率の表（財務省告示第 115 号 別表第三）
//     前月の社会保険料等控除後の給与等の金額と扶養親族等の数で率を選び、
//     社会保険料等控除後の賞与の額に掛ける。
//     出典（2026-10-25 に確認。PDF の文字をそのまま読み取って転記）:
//       https://www.nta.go.jp/publication/pamph/gensen/zeigakuhyo2026/data/15-16.pdf
// ---------------------------------------------------------------------------

export const BONUS_HEALTH_ANNUAL_MAX = 5_730_000
export const BONUS_PENSION_MONTHLY_MAX = 1_500_000

export interface BonusRateTable {
  year: number
  /** 率（10 万分率）。0 番目は 0% */
  rates: readonly number[]
  /**
   * 甲欄: 扶養親族等の数（0〜7 人以上）ごとに、rates[1]〜rates[20] の行の下限（千円・以上）。
   * rates[0]（0%）は rates[1] の下限未満。
   */
  kou: ReadonlyArray<readonly number[]>
  /** 乙欄: [下限（千円・以上）, 率] を下から順に。最初の下限未満は otsuBelow */
  otsu: ReadonlyArray<readonly [number, number]>
  otsuBelow: number
}

export const BONUS_RATE_TABLES: readonly BonusRateTable[] = [
  {
    year: 2026,
    rates: [
      0, 2042, 4084, 6126, 8168, 10210, 12252, 14294, 16336, 18378, 20420, 22462, 24504, 26546, 28588, 30630,
      32672, 35735, 38798, 41861, 45945,
    ],
    kou: [
      [82, 94, 260, 309, 342, 372, 402, 433, 520, 605, 684, 715, 752, 795, 854, 922, 1318, 1521, 2621, 3495],
      [107, 250, 289, 346, 373, 401, 430, 463, 520, 621, 705, 739, 778, 821, 882, 952, 1342, 1526, 2645, 3527],
      [143, 276, 321, 377, 400, 426, 457, 492, 525, 636, 728, 764, 804, 848, 910, 983, 1367, 1526, 2669, 3559],
      [181, 300, 354, 405, 424, 452, 484, 517, 550, 651, 751, 788, 830, 876, 938, 1013, 1391, 1538, 2693, 3590],
      [218, 300, 387, 431, 452, 477, 509, 540, 577, 666, 774, 813, 856, 903, 966, 1044, 1416, 1555, 2716, 3622],
      [251, 304, 412, 457, 479, 503, 531, 564, 604, 681, 798, 838, 881, 930, 994, 1074, 1440, 1555, 2740, 3654],
      [284, 343, 438, 483, 505, 527, 553, 589, 630, 697, 821, 862, 907, 957, 1022, 1104, 1464, 1555, 2764, 3685],
      [317, 383, 463, 508, 529, 552, 578, 614, 657, 708, 845, 887, 933, 985, 1051, 1135, 1489, 1583, 2788, 3717],
    ],
    otsuBelow: 10210,
    otsu: [
      [224, 20420],
      [295, 30630],
      [527, 38798],
      [1118, 45945],
    ],
  },
]

// ---------------------------------------------------------------------------
// 追加の法定控除（ADR 0043）
//
//   制度として新しい種類の控除が始まったとき（例: 2026 年 4 月の子ども・子育て支援金）に、
//   コードを変えずに足せるようにするための表。公開された法令値ファイルの EXTRA_DEDUCTION_RULES で届く（rules-pack.ts）。
//   いまは空。ここにある控除は、明細の自動の行として入り（名前で置き換えられる）、会社負担の見込みにも数える。
//   足せるのは「率 × 標準報酬月額（賞与は標準賞与額）または総額」の形だけ。表の形が違う控除は、コードの変更が要る。
// ---------------------------------------------------------------------------

export const EXTRA_DEDUCTION_APPLIES_TO = ['health_insured', 'pension_insured', 'employment_insured'] as const
export const EXTRA_DEDUCTION_BASES = ['standard', 'gross'] as const
export const EXTRA_DEDUCTION_ROUNDINGS = ['insurance', 'floor', 'round'] as const

export interface ExtraDeductionRule {
  /** 識別子（英小文字・数字・_）。同じ識別子で期間の違う行を足せる */
  code: string
  /** 明細の控除の行の名前（20 文字まで）。もう一度計算したとき、この名前の行が置き換わる */
  name: string
  /** 保険料の対象月（給与）・支払った月（賞与）のうち、適用する最初と最後の月 */
  from: { year: number; month: number }
  to: { year: number; month: number }
  /** かかる人: 健康保険に入っている・厚生年金に入っている・雇用保険に入っている（役員を除く） */
  appliesTo: (typeof EXTRA_DEDUCTION_APPLIES_TO)[number]
  /** かける額: 標準報酬月額（賞与は標準賞与額）・総額 */
  base: (typeof EXTRA_DEDUCTION_BASES)[number]
  /** 本人の負担率（10 万分率。1 = 0.001%） */
  employeeRate: number
  /** 会社の負担率（10 万分率。会社負担の見込みに使う。会社負担が無ければ 0） */
  employerRate: number
  /** 端数: insurance = 50 銭以下切り捨て・50 銭超切り上げ／floor = 切り捨て／round = 四捨五入 */
  rounding: (typeof EXTRA_DEDUCTION_ROUNDINGS)[number]
  /** 社会保険料として、所得税の計算で差し引くか（差し引く = 明細の種類は「社会保険料」） */
  deductibleFromTax: boolean
}

export const EXTRA_DEDUCTION_RULES: readonly ExtraDeductionRule[] = []

// ---------------------------------------------------------------------------
// 法令の値を最後に確かめた日と、次に確かめる期限（2026-10-25）
//
//   料率・税額表・通勤手当の限度額は法令・告示・協会けんぽの公表値で、毎年（ときには年の途中にも）変わる。
//   使う会社の経営者が改正を追わなくても済むよう、保守する側が公表値を確かめて、ここを更新して全社へ届ける。
//   - 期間のある表（健康保険・雇用保険・所得税など）は、期間の外では計算しない（黙って古い値を使わない）
//   - 期間の無い表（通勤手当・標準報酬月額の等級など）や年の途中の改正に備え、確かめた日と次の期限を持つ。
//     期限を過ぎると、計算の結果と会社設定の画面に「確認が切れている」と出す
//   更新したら REVIEWED_ON と REVIEW_BY を進める（docs/operations.md 3-10）。
// ---------------------------------------------------------------------------

/**
 * 公表値をすべて確かめた日。
 * let にしているのは、公開された法令値ファイル（rules-pack.ts。ADR 0042）がより新しい日付を持つときに、
 * 読み込んだ側から進められるようにするため。import した側には最新の値が見える（ES モジュールの live binding）。
 */
export let RULES_REVIEWED_ON = '2026-10-26'
/** 次に確かめる期限（協会けんぽの翌年度の料率は 2 月ごろ公表・3 月分から）。上と同じく、公開された法令値ファイルが進める。 */
export let RULES_REVIEW_BY = '2027-02-20'

/** rules-pack.ts だけが呼ぶ。確かめた日と期限を、読み込んだ法令値ファイルの値に進める。 */
export function setRulesReviewDates(reviewedOn: string, reviewBy: string): void {
  RULES_REVIEWED_ON = reviewedOn
  RULES_REVIEW_BY = reviewBy
}

/** 登録している表が、どこまでの月・年をカバーしているか（画面に出す） */
export function rulesCoverage(): Array<{ label: string; until: string }> {
  const lastPeriod = <T extends { to: { year: number; month: number } }>(rows: readonly T[]): string => {
    const last = rows.reduce((max, row) => (monthIndex(row.to.year, row.to.month) > monthIndex(max.to.year, max.to.month) ? row : max))
    return `${last.to.year}年${last.to.month}月分まで`
  }
  const lastEmployment = Math.min(
    Math.max(...EMPLOYMENT_RATES.map((row) => row.fiscalYear)),
    Math.max(...EMPLOYMENT_EMPLOYER_RATES.map((row) => row.fiscalYear)),
  )
  const lastWithholding = Math.max(...WITHHOLDING_TABLES.map((row) => row.year))
  return [
    { label: '健康保険（協会けんぽ）・介護保険', until: lastPeriod(KYOKAI_HEALTH_RATES) },
    { label: '子ども・子育て支援金', until: lastPeriod(CHILD_SUPPORT_RATES) },
    { label: '雇用保険', until: `${lastEmployment}年度（${lastEmployment + 1}年3月）まで` },
    { label: '所得税（源泉徴収税額表）', until: `${lastWithholding}年分まで` },
    { label: '所得税（日額表の丙欄）', until: `${Math.max(...HEI_DAILY_TABLES.map((row) => row.year))}年分まで` },
    { label: '年末調整', until: `${Math.max(...YEAR_END_TABLES.map((row) => row.year))}年分まで` },
    { label: '所得税（賞与の算出率の表）', until: `${Math.max(...BONUS_RATE_TABLES.map((row) => row.year))}年分まで` },
  ]
}

export type RulesReviewState = 'ok' | 'due_soon' | 'overdue'

/** 今日（'YYYY-MM-DD'、日本時間）の時点で、確認の期限はどうか（30 日前から due_soon） */
export function rulesReviewState(today: string): RulesReviewState {
  if (today > RULES_REVIEW_BY) return 'overdue'
  const due = new Date(`${RULES_REVIEW_BY}T00:00:00Z`).getTime()
  const now = new Date(`${today}T00:00:00Z`).getTime()
  return due - now <= 30 * 24 * 60 * 60 * 1000 ? 'due_soon' : 'ok'
}

export function formatPlainDate(value: string): string {
  const [year, month, day] = value.split('-')
  return `${Number(year)}/${Number(month)}/${Number(day)}`
}
