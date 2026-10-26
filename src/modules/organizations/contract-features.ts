/**
 * 契約で使えるようにする機能（2026-10-26 利用者の指示「給与の自動計算はオプションにしたい。
 * ボタンひとつでできる仕組みで、こちらから有無を判断できるようにしたい」）。
 *
 * 【会社設定の画面には出さない】
 *   会社のオーナーが自分でオンにできると、契約していない機能が使えてしまう。
 *   オン・オフは開発側（構築する人）が `npm run setup:features` で切り替える（organization_settings に書く）。
 *
 * 【既定はオフ】
 *   新しい会社は、契約したものだけをオンにする。
 *
 * このファイルは scripts/setup からも読むので、`@/` の別名を使わず、ほかのファイルを import しない。
 */

export interface ContractFeature {
  /** organization_settings の key */
  key: string
  /** 構築ツールで見せる名前 */
  label: string
  /** オンにすると何が出るか */
  description: string
}

export const CONTRACT_FEATURES: readonly ContractFeature[] = [
  {
    key: 'payroll_auto_calc_enabled',
    label: '給与の自動計算',
    description:
      '総支給額から社会保険料・雇用保険料・所得税・住民税を計算する（賞与も）。個人の給与計算の設定・会社設定の「給与計算の前提」・法令の値の確認状況が出る。法令の値の毎月の確認（保守）の対象になる',
  },
]
