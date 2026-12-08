/**
 * 画面の検索（純粋関数）。2026-10-24 利用者の指示「検索するとそのページが開く」。
 *
 * 【探すのは画面だけ】
 *   利用者が選んだ範囲。人・取引先・請求書などの中身は探さない（中身は各画面の一覧で探す）。
 *
 * 【言い換えと読みでも見つける】
 *   画面の名前を正確に覚えていなくても見つかるよう、よく使う言い換え（給料→給与明細、口座→振込先 等）と、
 *   漢字に変える前のひらがな（きゅうよ 等。スマホで打ちかけでも当たるように）を画面ごとに持つ。
 *   ひらがな・カタカナ・全角・半角・大文字小文字の違いは無視する。
 *
 * 【権限はメニューと同じ規則】
 *   その人のメニューに出ない画面は、検索にも出さない（isLinkVisible を使う）。
 *   ただし隠すのは親切のためで、実際の遮断は各ページと RLS が行う。
 */

import type { Access, MemberRole } from '@/modules/auth/domain/roles'

import { isLinkVisible, type FeatureFlags, type LinkDefinition } from './menu'

export interface ScreenDefinition extends LinkDefinition {
  /** どこにある画面か（例: 経費、設定）。結果の 2 行目に出す */
  place: string
  /** 言い換え */
  keywords: readonly string[]
}

export interface ScreenHit {
  href: string
  label: string
  place: string
}

export const SCREENS: readonly ScreenDefinition[] = [
  { href: '/', label: 'ホーム', place: 'ホーム', keywords: ['ほーむ', 'とっぷ', 'トップ', '状況', 'ダッシュボード', '未精算'] },

  // 実績
  { href: '/performance/new', label: '実績を登録', place: '実績', featureFlag: 'performance', capability: 'performance.create', keywords: ['じっせきをとうろく', 'じっせき', 'にっぽう', 'けんすう', '実績入力', '件数', '日報', '稼働', '交通費'] },
  { href: '/performance', label: '自分の実績', place: '実績', featureFlag: 'performance', keywords: ['じぶんのじっせき', 'じっせき', '実績一覧', '件数', '成績'] },
  { href: '/performance/schedule/import', label: 'シフト表の取り込み', place: '実績', featureFlag: 'performance', capability: 'performance.shift', keywords: ['しふと', 'とりこみ', 'すぷれっどしーと', 'えくせる', 'シフト表', 'スプレッドシート', 'Excel', '貼り付け', '出勤予定'] },
  { href: '/performance/schedule', label: 'カレンダー', place: '実績', featureFlag: 'performance', capability: 'performance.create', keywords: ['かれんだー', 'しゅっきんよてい', 'しふと', 'よてい', '出勤予定', 'シフト', '予定', '入れ忘れ'] },
  { href: '/performance/summary', label: '実績の全体', place: '実績', featureFlag: 'performance', capability: 'performance.view_all', keywords: ['じっせきのぜんたい', 'ぜんたい', 'ていしゅつ', 'みていしゅつ', '全体', 'サマリー', '提出状況', '未提出', '生産性'] },
  { href: '/performance/submissions', label: '提出履歴', place: '実績', featureFlag: 'performance', capability: 'performance.view_all', keywords: ['ていしゅつりれき', 'りれき', 'ていしゅつりつ', 'みていしゅつ', 'おくれ', '提出履歴', '履歴', '提出率', '未提出', '遅れ', '過去'] },
  { href: '/performance/carriers', label: '実績の内訳', place: '実績', featureFlag: ['performance', 'performanceMonthly'], capability: 'performance.view_all', keywords: ['うちわけ', 'きゃりあべつ', 'きゃりあ', 'キャリア別', 'キャリア', '会社別', '現場別'] },
  { href: '/performance/leave', label: '希望休（承認・却下）', place: '実績', featureFlag: ['performance', 'performanceLeave'], capability: 'performance.leave', keywords: ['きぼうきゅう', 'やすみ', '休み', '希望休', '休暇'] },
  { href: '/performance/store-report', label: '店舗の実績を入れる', place: '実績', featureFlag: ['performance', 'performanceStoreReports'], capability: 'performance.create', keywords: ['てんぽ', '店舗', 'てんぽのじっせき', '店舗の実績', '店舗実績', 'にっぽう', '日報'] },
  { href: '/performance/leave/new', label: '希望休を申請する', place: '実績', featureFlag: ['performance', 'performanceLeave'], capability: 'performance.create', keywords: ['きぼうきゅう', 'やすみ', '休み', '希望休', '休暇', 'しんせい'] },
  { href: '/performance/weekly', label: '週次の集計', place: '実績', featureFlag: ['performance', 'performanceWeekly'], capability: 'performance.view_all', keywords: ['しゅうじのしゅうけい', 'しゅうじ', '週次', '週', '週報'] },
  { href: '/performance/submission-settings', label: '提出設定', place: '実績', featureFlag: 'performance', capability: 'performance.submission', keywords: ['ていしゅつせってい', 'ていしゅつ', '提出', '曜日', '締め'] },

  // 経費
  { href: '/expenses/new', label: '経費を申請', place: '経費', capability: 'expense.create', keywords: ['けいひをしんせい', 'しんせい', 'りょうしゅうしょ', 'れしーと', 'たてかえ', '申請', '領収書', 'レシート', '立替', '経費入力'] },
  { href: '/expenses', label: '経費の一覧', place: '経費', keywords: ['けいひのいちらん', 'けいひ', '経費', '申請一覧', '差し戻し'] },
  { href: '/approvals', label: '承認待ち', place: '経費', capability: 'expense.approve', keywords: ['しょうにんまち', 'しょうにん', '承認', '却下', '差し戻し', 'まとめて承認'] },
  { href: '/expenses/transport', label: '交通費', place: '経費', capability: 'expense.create', keywords: ['こうつうひ', 'でんしゃ', 'ばす', '電車', 'バス', '区間', '通勤'] },
  { href: '/expenses/monthly', label: '月次集計', place: '経費', capability: ['expense.view_all', 'report.export'], keywords: ['げつじしゅうけい', 'しゅうけい', '集計', '月次', '経費の合計'] },

  // 請求書
  { href: '/invoices/new', label: '請求書を作る', place: '請求書', capability: 'invoice.create', hiddenBy: 'invoicesOff', keywords: ['せいきゅうしょをつくる', 'せいきゅう', 'みつもり', '請求', '見積', 'インボイス', '新規請求'] },
  { href: '/invoices', label: '請求書の一覧', place: '請求書', anyCapability: ['invoice.create', 'invoice.view_all'], hiddenBy: 'invoicesOff', keywords: ['せいきゅうしょのいちらん', 'せいきゅうしょ', '請求書', '発行', '送信', '予約'] },
  { href: '/invoices/unpaid', label: '未入金', place: '請求書', capability: 'invoice.view_all', hiddenBy: 'invoicesOff', keywords: ['みにゅうきん', 'にゅうきん', 'かいしゅう', '入金', '回収', '売掛', '催促'] },
  { href: '/payslips', label: '給与明細', place: '請求書', featureFlag: 'payslip', keywords: ['きゅうよめいさい', 'きゅうよ', 'きゅうりょう', 'めいさい', '給与', '給料', '明細', '支払明細書', '源泉', '月ごと'] },
  { href: '/payslips/new', label: '給与明細を作る', place: '請求書 → 給与明細', featureFlag: 'payslip', capability: 'payslip.manage', keywords: ['きゅうよめいさいをつくる', 'きゅうよけいさん', 'こうじょ', 'しゃかいほけん', 'じゅうみんぜい', '給与計算', '給料', '控除', '社会保険', '所得税', '住民税'] },
  { href: '/payslips/people', label: '給与（個人）', place: '請求書 → 給与明細', featureFlag: 'payslip', capability: 'payslip.manage', keywords: ['きゅうよこじん', 'こじん', 'ひとごと', '人ごと', 'ひょうじゅんほうしゅう', 'ふよう', 'じゅうみんぜい', 'ぜいりし', '個人', '標準報酬', '扶養', '住民税', '税理士', 'ZIP', 'まとめてダウンロード'] },
  { href: '/payslips/totals', label: '給与の集計・納付', place: '請求書 → 給与明細', featureFlag: 'payslip', capability: 'payslip.manage', keywords: ['しゅうけい', 'のうふ', 'きゅうよしわけ', 'しわけ', 'げんせんしょとくぜい', 'じゅうみんぜいのうふ', 'のうきのとくれい', '集計', '納付', '給与仕訳', '仕訳', '源泉所得税', '住民税', '納期の特例', '会計ソフト'] },
  { href: '/payslips/year-end', label: '年末調整', place: '請求書 → 給与明細', featureFlag: 'payslip', capability: 'payslip.manage', keywords: ['ねんまつちょうせい', 'ねんちょう', 'げんせんちょうしゅうひょう', 'しはらいちょうしょ', 'きゅうよしはらいほうこくしょ', 'ふよう', '年末調整', '年調', '源泉徴収票', '支払調書', '給与支払報告書', '扶養', '保険料控除', '住宅ローン'] },

  // 精算
  { href: '/settlements', label: '精算', place: '精算', capability: 'settlement.execute', keywords: ['せいさん', 'へんきん', 'ふりこみ', '返金', '振込', '立替の精算', '支払い'] },

  // 設定
  { href: '/settings', label: '会社情報', place: '設定', capability: 'organization.manage', keywords: ['かいしゃじょうほう', 'かいしゃせってい', 'とうろくばんごう', 'じゅうしょ', 'どめいん', '会社設定', '会社名', '登録番号', 'インボイス', '住所', '電話番号', 'ドメイン', 'ログイン制限', '機能'] },
  { href: '/settings/partners', label: '取引先', place: '設定', capability: 'master.partners', hiddenBy: 'partnersOff', keywords: ['とりひきさき', 'こきゃく', 'おきゃくさま', '顧客', '取引先', 'お客様', '請求先', 'クライアント'] },
  { href: '/settings/categories', label: '経費の分類', place: '設定', capability: 'master.expense', keywords: ['けいひのぶんるい', 'かんじょうかもく', 'かもく', 'ようと', '勘定科目', '科目', '用途', '分類'] },
  { href: '/settings/bank-accounts', label: '振込先', place: '設定', capability: 'master.bank', keywords: ['ふりこみさき', 'こうざ', 'ぎんこう', '口座', '銀行', '振込'] },
  { href: '/settings/performance', label: '実績のマスタ', place: '設定', featureFlag: 'performance', capability: 'master.performance', keywords: ['事業', 'じぎょう', 'じっせきのますた', 'きゃりあ', 'かいしゃめい', 'げんば', 'じっせきこうもく', 'キャリア', '会社名', '現場', '実績項目', 'マスタ'] },
  { href: '/settings/line', label: 'LINE 連携', place: '設定', featureFlag: 'line', keywords: ['らいん', 'らいんれんけい', 'つうち', 'ライン', 'LINE', '通知', '連携'] },
  { href: '/settings/members', label: 'メンバー', place: '設定', capability: 'organization.manage', keywords: ['めんばー', 'しゃいん', 'しょうたい', 'けんげん', '社員', '招待', '権限', 'ロール', 'オーナー', '管理者', '停止'] },
  { href: '/settings/roles', label: '役職', place: '設定', capability: 'organization.manage', keywords: ['やくしょく', 'けんげん', 'てんちょう', '役職', '権限', '店長', 'できること'] },
  { href: '/settings/integrations', label: '外部連携', place: '設定', capability: 'organization.manage', keywords: ['がいぶれんけい', 'ぐーぐる', 'どらいぶ', 'すぷれっどしーと', 'Google', 'グーグル', 'ドライブ', 'スプレッドシート'] },
  { href: '/settings?tab=invoice', label: '請求書・メールの設定', place: '会社設定', capability: 'organization.manage', keywords: ['せいきゅうしょばんごう', 'せっとうじ', 'はすう', 'しょうひぜい', 'さしだしにん', 'てんぷれーと', 'ふぁいるくぶん', '請求書番号', '接頭辞', '端数処理', '消費税', '差出人', 'BCC', 'テンプレート', '件名', '転送先', '障害の通知先', 'ファイル区分', 'フォルダ'] },
  { href: '/settings?tab=expense', label: '経費の設定', place: '会社設定', capability: 'organization.manage', keywords: ['じこしょうにん', 'げつじしゅうけい', 'にゅうりょくきげん', '自己承認', '月次集計メール', '入力期限', '申請時に必須'] },
  { href: '/settings?tab=performance', label: '実績の設定', place: '会社設定', capability: 'organization.manage', keywords: ['じっせきかんり', 'くらいあんと', '実績管理を使う', 'クライアント', '発注元', '実績と交通費'] },
  { href: '/settings?tab=payroll', label: '給与の設定', place: '会社設定', capability: 'organization.manage', keywords: ['きゅうよけいさん', 'けんこうほけん', 'きょうかいけんぽ', 'こようほけん', 'しょうよ', '給与計算', '健康保険', '協会けんぽ', '健康保険組合', '都道府県', '雇用保険', '賞与', '給与明細を使う'] },
  { href: '/settings?tab=line', label: 'LINE 通知の設定', place: '会社設定', capability: 'organization.manage', keywords: ['らいんつうち', 'つうちするできごと', 'つうすう', 'ともだちついか', 'LINE 通知', '通知する出来事', '通数', '友だち追加', 'LIFF', 'LINE でログイン'] },
]

/** 比べやすい形にする（全角半角・大小・カタカナ→ひらがな・空白を揃える）。 */
export function normaliseForSearch(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
    .replace(/[\s　・／/（）()「」→-]/g, '')
}

/**
 * 入れた言葉に当たる画面を、当たりの強い順に返す。
 * 強さ: 名前が言葉で始まる ＞ 名前に含む ＞ 言い換えが言葉で始まる ＞ 言い換え・場所に含む
 */
export function searchScreens(
  query: string,
  access: MemberRole | Access,
  flags: FeatureFlags,
  limit = 8,
): ScreenHit[] {
  const needle = normaliseForSearch(query)
  if (needle === '') return []

  const scored: Array<{ hit: ScreenHit; score: number; order: number }> = []
  SCREENS.forEach((screen, order) => {
    if (!isLinkVisible(screen, access, flags)) return
    const label = normaliseForSearch(screen.label)
    const keywords = screen.keywords.map(normaliseForSearch)
    const place = normaliseForSearch(screen.place)

    let score = 0
    if (label.startsWith(needle)) score = 4
    else if (label.includes(needle)) score = 3
    else if (keywords.some((word) => word.startsWith(needle))) score = 2
    else if (keywords.some((word) => word.includes(needle) || needle.includes(word)) || place.includes(needle)) score = 1
    if (score > 0) scored.push({ hit: { href: screen.href, label: screen.label, place: screen.place }, score, order })
  })

  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((item) => item.hit)
}
