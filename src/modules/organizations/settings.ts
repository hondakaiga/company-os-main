/**
 * 会社ごとの設定（organization_settings）の型定義とアクセサ。
 *
 * 【このファイルが Company OS の中核】
 *   会社名・登録番号・振込先・勘定科目・税率端数処理・請求書番号接頭辞・締め日など、
 *   会社によって変わる値はすべてここに定義された key で DB に保存する。
 *
 *   コードのどこかに会社固有の値を書きたくなったら、まずここに key を追加する。
 *   「if (company === 'Vertex')」のような分岐を書いてはならない（要件 0-4）。
 *
 * 【既定値について】
 *   ここに書く既定値は「どの会社にも当てはまる中立な値」に限る。
 *   特定の会社に都合の良い値を既定値にすると、実質的なハードコードになる。
 *   例: tax_round の既定値は 'round'（一般的な四捨五入）であり、
 *       Vertex の 'ceil' は seed スクリプトで投入する。
 */

import { z } from 'zod'

/** 支払サイトのルール（詳細は modules/invoices/domain/due-date.ts）。 */
const paymentTermRuleSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('month_end'), offset_months: z.number().int() }),
  z.object({ type: z.literal('day_of_month'), offset_months: z.number().int(), day: z.number().int().min(1).max(31) }),
  z.object({ type: z.literal('days_after'), days: z.number().int().min(0) }),
])

/**
 * 設定のスキーマ。key ごとに Zod スキーマと既定値を定義する。
 * DB に行が存在しない場合は既定値が使われる。
 */
export const organizationSettingsSchema = z.object({
  // ── 会社情報（PDF・メールに印字される） ──────────────────────────
  /** 登録番号。T + 13 桁。インボイス制度の必須項目。 */
  invoice_registration_number: z.string().regex(/^T\d{13}$/).nullable().default(null),
  /** 郵便番号。 */
  postal_code: z.string().nullable().default(null),
  /** 住所。 */
  address: z.string().nullable().default(null),
  /** 電話番号。 */
  tel: z.string().nullable().default(null),
  /** 問い合わせ先メールアドレス（請求書 PDF とメール署名に印字）。 */
  contact_email: z.string().email().nullable().default(null),

  // ── 振込先 ────────────────────────────────────────────────
  bank_name: z.string().nullable().default(null),
  bank_branch: z.string().nullable().default(null),
  bank_account_type: z.enum(['ordinary', 'checking']).nullable().default(null),
  bank_account_number: z.string().nullable().default(null),
  bank_account_holder: z.string().nullable().default(null),

  // ── 請求書 ────────────────────────────────────────────────
  // 請求書番号の接頭辞（invoice_number_prefix）は 039 で使わなくなった（請求書に番号を付けない。ADR 0024）
  /** 消費税の端数処理。会社ごとに異なる。 */
  tax_round: z.enum(['ceil', 'floor', 'round']).default('round'),
  /** 請求書メールの件名テンプレート。 */
  invoice_mail_subject_template: z.string().default('【請求書】{{subject}}（{{company_name}}）'),
  /** 請求書メールの本文テンプレート。金額・番号・期限を含めないこと。 */
  invoice_mail_body_template: z.string().default(''),

  // ── ファイル保存 ──────────────────────────────────────────
  /** 取引先の区分 → 保存フォルダ名。3 つ以上に増やせる。 */
  file_categories: z.record(z.string(), z.string()).default({}),

  // ── メール ────────────────────────────────────────────────
  mail_from_address: z.string().email().nullable().default(null),
  mail_from_name: z.string().nullable().default(null),
  /** 控えの BCC 先。複数可。 */
  mail_bcc: z.array(z.string().email()).default([]),
  /**
   * 使っていない（受け取った請求書のメール取り込みは 2026-11-13 に外した。ADR 0034）。
   * 入っている会社の設定を読めるように、キーだけ残す。画面では出さず、保存もしない。
   */
  inbound_address: z.string().email().nullable().default(null),
  /**
   * 障害の通知先。予約送信や受領請求書の取込が失敗したときに知らせる。
   * 空なら通知しない（気づけないので、運用開始までに必ず設定すること）。
   */
  alert_recipients: z.array(z.string().email()).default([]),

  // ── 経費・精算 ────────────────────────────────────────────
  /** 月次集計メールの送信日（1-28）。既定は毎月 1 日。 */
  monthly_report_day: z.number().int().min(1).max(28).default(1),
  /** 月次集計メールの宛先。 */
  monthly_report_recipients: z.array(z.string().email()).default([]),
  /**
   * 使用日から申請までの上限日数。
   * 電子帳簿保存法のスキャナ保存における「入力期間の制限」に対応する。
   * 超過した申請は警告表示する（ブロックはしない）。
   */
  receipt_input_limit_days: z.number().int().min(1).default(37),

  /**
   * 交通費に使う勘定科目のコード（024）。
   *
   * 会社によって科目の作りが違うため、どの科目に入れるかは設定で持つ。
   * 既定は、どの会社にも最初から入っている「旅費交通費」のコード。
   */
  transport_category_code: z.string().min(1).max(64).default('travel'),

  // --- 給与明細 / 支払明細書（025）---

  // 明細番号（payslip_number_prefix）は 037 で使わなくなった（明細に番号を付けない。ADR 0021 追記）
  /** 本人へ送るメールの件名。{{title}} は「給与明細書」「賞与明細書」「支払明細書」。 */
  payslip_mail_subject_template: z
    .string()
    .default('{{year}}年{{month}}月の{{title}}（{{company_name}}）'),
  payslip_mail_body_template: z.string().default(''),
  /**
   * 給与明細を使うか。
   *
   * 請求書だけを使う会社もあるため、既定は無効にしておく。
   * 有効にするまでメニューにも出さない（performance_enabled と同じ考え方）。
   */
  payslip_enabled: z.boolean().default(false),
  /**
   * 請求書（発行・未入金・受領）と取引先を使うか（2026-11-12 利用者の指示
   * 「請求書も同じように、会社設定でオン・オフを切り替えられるようにしてほしい」）。
   *
   * これまでどの会社でも使えていたため、既定は有効（入れていない会社の動きを変えない）。
   * 無効にするとメニュー・画面・操作を止める。作った請求書・取引先は消さない。
   */
  invoice_enabled: z.boolean().default(true),

  // --- 給与計算（031・ADR 0018）---
  //   料率・税額表は法定の値なので modules/payroll/domain/rates.ts に持つ。
  //   会社ごとに違う「どの健康保険か」「事業の種類」「いつ引くか」だけをここで選ぶ。

  /**
   * 協会けんぽの支部（都道府県のコード。rates.ts の PREFECTURES）。
   * 既定は未設定。未設定の間は健康保険料を自動で計算しない（勝手に東京などにしない）。
   */
  payroll_prefecture: z.string().max(32).nullable().default(null),
  /** 健康保険組合の健康保険料率（全額・%）。入れると協会けんぽより優先する。 */
  payroll_health_rate_percent: z.number().min(0).max(20).nullable().default(null),
  /** 健康保険組合の介護保険料率（全額・%）。 */
  payroll_care_rate_percent: z.number().min(0).max(10).nullable().default(null),
  /** 雇用保険の事業の種類。 */
  payroll_employment_business: z
    .enum(['general', 'agriculture', 'construction'])
    .default('general'),
  /**
   * 社会保険料をいつの給与から引くか。
   * 'next_month' = 翌月徴収（支払月の前月分を引く。法律上の原則）、'same_month' = 当月徴収。
   */
  payroll_social_collection: z.enum(['next_month', 'same_month']).default('next_month'),
  /**
   * 労災保険率（1000 分の。事業の種類で決まる。例: 3）。会社負担の労働保険料の見込みに使う（041）。
   * 事業の種類は会社ごとに違うため、既定は未設定（労災保険の見込みを出さない）。
   */
  payroll_workers_comp_rate_permille: z.number().min(0).max(100).nullable().default(null),
  /**
   * 健康保険組合で、会社負担の健康保険料率（%）が本人負担と違うとき（041）。協会けんぽ・折半なら未設定。
   * 会社負担の社会保険料（法定福利費）の見込みに使う。
   */
  payroll_health_employer_rate_percent: z.number().min(0).max(20).nullable().default(null),
  /**
   * 賞与の明細（賞与明細書）を使うか（036・ADR 0021）。
   * 賞与を出さない会社もあるためオプションにし、既定は使わない。
   * オンにすると、雇用の方に毎月の給与とは別の「賞与明細書」を作れる（同じ月に 1 枚まで）。
   */
  payroll_bonus_enabled: z.boolean().default(false),
  /**
   * 社員が年末調整の申告を自分の画面から出せるようにするか（041・ADR 0027）。
   * 紙の申告書を集めて管理者が写す会社もあるためオプションにし、既定は使わない。
   * オンでも、管理者が紙の申告書から写すこともできる（取り込むまでは本人の申告と管理者の入力は別に持つ）。
   */
  payroll_year_end_self_service: z.boolean().default(false),
  /**
   * 源泉所得税の納期の特例（2026-10-26）。税務署の承認を受けた会社（常時 10 人未満）は、
   * 1〜6 月分を 7 月 10 日、7〜12 月分を翌年 1 月 20 日にまとめて納める。既定は受けていない（毎月 10 日）。
   */
  payroll_withholding_special_due: z.boolean().default(false),
  /**
   * 住民税（特別徴収）の納期の特例（2026-10-26）。市区町村の承認を受けた会社は、
   * 6〜11 月分を 12 月 10 日、12〜翌 5 月分を 6 月 10 日にまとめて納める。既定は受けていない。
   */
  payroll_resident_special_due: z.boolean().default(false),
  /**
   * 給与仕訳の勘定科目（2026-10-26）。キーは modules/payroll/domain/totals.ts の JOURNAL_ACCOUNT_KEYS。
   * 入っていないキーは一般的な名前（DEFAULT_JOURNAL_ACCOUNTS）を使う。
   */
  payroll_journal_accounts: z.record(z.string(), z.string().max(40)).default({}),
  /**
   * 給与の振込元（041・ADR 0027）。全銀形式の振込データのヘッダーに使う。
   * 形は modules/payroll/domain/zengin.ts の TransferSource（委託者コード・会社の口座・振込の種類）。
   * 銀行と契約して決まる値なので、既定は未設定（振込データを作らない）。
   */
  payroll_transfer_source: z.record(z.string(), z.string().max(60)).nullable().default(null),

  // ── LINE 通知 ─────────────────────────────────────────────
  /**
   * LINE 通知を使うか。
   *
   * 既定は無効。有効にしてもメールは止めない（LINE は追加の経路）。
   */
  line_enabled: z.boolean().default(false),
  /**
   * どの出来事を LINE に送るか。
   *
   * 既定は空＝何も送らない。無料枠が月 200 通しかないため、
   * 「有効にしたら全部飛ぶ」ではなく「必要なものだけ選ぶ」を既定にする。
   */
  line_notify_events: z.array(z.string().min(1).max(64)).default([]),
  /**
   * 出来事ごとの宛先（管理者向けの通知だけ）。
   *
   * 形は { "invoice_sent": ["<メンバーID>", ...], ... }。
   * 空か未設定の出来事は admin / owner 全員に送る（従来どおり）。
   *
   * 【なぜ役割だけで決めないのか】
   *   「請求書は経理の人だけ、経費は現場の責任者だけ」のように、
   *   同じ admin でも見たい通知が違う会社がある。
   *   役割を増やして表現すると権限まで変わってしまうため、宛先だけを分ける。
   *
   * 【本人宛の通知には効かない】
   *   経費の承認・差し戻し・精算・給与明細は、宛先が本人に決まっている。
   *   他人に横流しできる余地を作らない。
   */
  line_event_recipients: z.record(z.string(), z.array(z.string())).default({}),
  /**
   * 実績の提出状況とリマインドを送る時刻（0〜23、JST）。
   *
   * 会社によって締め切りの感覚が違う（夜まで現場にいる会社もあれば、
   * 夕方で区切る会社もある）ため、固定にしない。
   * Cron は毎時走り、この時刻に当たった会社にだけ送る。
   */
  performance_daily_notice_hour: z.number().int().min(0).max(23).default(22),
  /**
   * 実績の「全体」の画面で、事業をまとめて見るタブの名前（事業が 2 つ以上あるときに出る）。
   * 2026-10-25 利用者の指示「全体の中にそれぞれの事業の実績を集計を入れて、タブのタイトルは自分で決めたい」。
   * 事業ごとのタブの名前は、実績のマスタの「事業の名前」。
   */
  performance_overview_label: z.string().trim().min(1).max(20).default('全事業'),
  /**
   * 1 か月に送ってよい通数の上限。
   *
   * 公式アカウントの無料プランは月 200 通。既定をその値にしておき、
   * 達したら送信をやめて記録だけ残す。有料プランに切り替えた会社は
   * この数字を上げる。プラン名をコードに書かないための設定。
   */
  line_monthly_quota: z.number().int().min(0).max(1_000_000).default(200),
  /**
   * 公式アカウントの友だち追加 URL。
   *
   * 会社ごとに違うため設定で持つ。連携の案内画面に出す。
   */
  line_add_friend_url: z.string().default(''),
  /**
   * LINE でログインできるようにするか（ADR 0014）。
   *
   * 既定は無効。有効にしても Google ログインは残る（LINE は追加の入口）。
   * ログインできるのは、通知の連携（6 桁コード）を済ませた人だけ。
   * 連携はログインした本人（Google かメールのコード）にしかできないため、本人確認はそこで済んでいる。
   */
  line_login_enabled: z.boolean().default(false),
  /**
   * LINE の中でアプリを開くための LIFF アプリの ID（ADR 0014）。
   *
   * LIFF アプリは会社ごとの LINE ログインチャネルに作るため、ID も会社ごとに違う。
   * 設定画面の「LIFF アプリを作る」で自動的に入る。手で作った場合はここに貼る。
   * 秘密の値ではない（LIFF の URL に含まれて誰にでも見える）。
   */
  line_liff_id: z
    .string()
    .regex(/^$|^[0-9]+-[A-Za-z0-9]+$/, 'LIFF ID の形式が正しくありません（例: 1234567890-AbCdEfGh）')
    .default(''),

  /** 自己承認を許可するか。既定は禁止。 */
  allow_self_approval: z.boolean().default(false),
  /**
   * 経費の分類を「勘定科目」として扱うか。
   *
   * 既定は false。主な対象（経理担当者がいない小規模事業者）には
   * 正式な勘定科目を選べる人がいないため、既定では「用途」として
   * ワンタップで選ぶ簡易な分類にする。
   * 税理士が勘定科目でのデータを求める会社だけ true にする。
   *
   * true / false のどちらでも分類そのものは残る（集計に必要なため）。
   * 変わるのは「必須かどうか」と「呼び名」だけで、過去のデータは壊れない。
   */
  expense_category_enabled: z.boolean().default(false),

  // ── 実績管理 ──────────────────────────────────────────────
  /**
   * 実績管理を使うか。
   *
   * 【なぜ機能ごと切り替えられるようにするか】
   *   実績管理（キャリア別の MNP・新規などの件数を集計する機能）は
   *   携帯販売代理店向けの業種特化機能であり、使わない導入先がある。
   *   既定を false にしておけば、別の業種の会社では上部メニューに
   *   「実績」が出ず、画面も開かない。
   *
   *   既定値はどの会社にも当てはまる値にする（規約 2-2）ため false。
   *   使う会社だけが会社設定で on にする。
   */
  performance_enabled: z.boolean().default(false),
  /**
   * 実績の登録画面で交通費も入れられるようにするか（key 名は最初の実装のまま）。
   *
   * 実績の登録画面（稼働ありのとき）に交通費（金額と区間）の欄を出す。入力は 1 画面で終わらせる。
   * 入れ忘れた日・備考を付けたい日は、経費 →「交通費」で入れる。
   * （以前はカレンダーでも入れられたが、2026-11-03 の利用者の指示で外した。入れる場所は経費の画面にまとめる）
   * 入れた交通費は、保存した時点でその日の交通費（経費・1 日 1 行）として申請される。
   * 交通費を払わない会社もあるため、既定は無効。
   */
  performance_transport_input: z.boolean().default(false),
  /**
   * 実績の明細で「クライアント」（その仕事の発注元・委託元）を記録するか。
   *
   * 実績の標準は「どの現場で・だれが・何件」を見えるようにすること。
   * 発注元ごとに集計したい会社だけが有効にする（使わない会社の方が多いため、既定は無効）。
   * 有効にすると、明細ごとにクライアントが必須になる（DB の app.save_performance_day も同じ判定をする）。
   * クライアントは取引先（partners）から選ぶ。
   */
  performance_client_enabled: z.boolean().default(false),
  /**
   * 希望休の申請（2026-11-16 利用者の指示。050・ADR 0037）。
   * 本人が 実績 →「自分の実績」から休みたい日を申請し、「希望休に対応する」役職の人が承認・却下する。
   * 承認するとその日は本人の提出対象（出勤予定）から外れる。使わない会社の方が多いため、既定は無効。
   */
  performance_leave_request_enabled: z.boolean().default(false),
  /**
   * 店舗の実績（2026-12-08 利用者の指示。052・ADR 0039）。
   * 実績の登録画面に「店舗の実績」の欄を出し、誰でも（実績を登録できる人なら）店舗の 1 日の件数を入れられる。
   * 同じ店舗・同じ日は上書き。「全体」の店舗別はこの数字だけで出す。既定は無効。
   */
  performance_store_reports_enabled: z.boolean().default(false),
  /**
   * 希望休の締め切り（1〜28）。「その月の希望休は前月の N 日まで」。null は締め切りなし（既定）。
   */
  performance_leave_request_deadline_day: z.number().int().min(1).max(28).nullable().default(null),
  /**
   * 実績の集計の区切り（2026-11-01 利用者の指示「週次集計と月次集計を会社ごとに選択式に」。ADR 0029）。
   *   performance_monthly_view … 月ごとの集計（実績 →「内訳」と、「全体」の月の数字・推移・社員別）を使う
   *   performance_weekly_view  … 週ごとの集計（実績 →「週次」と、現場ごとの週の区切り）を使う
   * 少なくとも一方はオン（会社設定の保存で確かめる）。これまでどおり両方使えるよう、既定は両方オン。
   */
  performance_monthly_view: z.boolean().default(true),
  performance_weekly_view: z.boolean().default(true),
  /**
   * 実績項目の名前（030）。項目のキー（mnp・new・up・card・denki・hikari・extra1〜4）→ 名前。
   * 書いていない項目は既定の名前（MNP・新規…・追加項目1…）。
   */
  performance_item_labels: z.record(z.string(), z.string()).default({}),
  /**
   * 使わない実績項目（030）。入力画面・集計・CSV に出なくなる（過去の件数は残る）。
   * 追加用の枠（extra1〜4）は、会社が名前を付けて使うまで隠しておく。
   */
  performance_items_hidden: z.array(z.string()).default(['extra1', 'extra2', 'extra3', 'extra4']),
  /**
   * シフト表の取り込みで、表の読み方の指定を覚えておく（049・ADR 0035）。
   * 取り込みの画面で人が直した指定（人の並び・記号ごとの出勤／休み・表の名前とメンバーの対応）。
   * 会社設定の画面では出さない。書くのは取り込みの画面だけ（DB の app.save_shift_import_preset）。
   */
  performance_shift_import_preset: z
    .object({
      orientation: z.enum(['people_rows', 'people_cols']).nullable().default(null),
      symbols: z.record(z.string().max(60), z.enum(['work', 'off'])).default({}),
      names: z.record(z.string().max(80), z.string().max(64)).default({}),
    })
    .nullable()
    .default(null),
  /**
   * シフト表のスプレッドシート（2026-12-04 利用者の指示。051・ADR 0038）。
   * 会社が Rakumy のサービスアカウントに編集者として共有したスプレッドシートを、
   * 取り込みの画面で直接読み、承認した希望休をその日のマスに書き込む。null は連携しない（既定）。
   *   sheet_name   … シート名の決まり（{year}・{month}・{mm} を月に置き換える）。null なら月の名前のシートを探す
   *   leave_symbol … 希望休を書き込むときの記号（日本の勤務表で広く使う「休」を既定にする）
   * 会社設定の画面では出さない。書くのは取り込みの画面だけ（DB の app.save_shift_sheet_source）。
   */
  performance_shift_sheet: z
    .object({
      spreadsheet_id: z.string().regex(/^[a-zA-Z0-9_-]{10,}$/),
      sheet_name: z.string().trim().min(1).max(100).nullable().default(null),
      leave_symbol: z.string().trim().min(1).max(10).default('休'),
    })
    .nullable()
    .default(null),

  // ── 認証 ──────────────────────────────────────────────────
  /** 許可するメールドメイン。空配列なら制限しない（メンバー登録は別途必要）。 */
  allowed_email_domains: z.array(z.string()).default([]),
  google_login_enabled: z.boolean().default(true),
  google_workspace_connected: z.boolean().default(false),

  // ── 表示 ──────────────────────────────────────────────────
  /** 業務日付の基準タイムゾーン。締め日・月次集計の計算に使う。 */
  timezone: z.string().default('Asia/Tokyo'),
})

export type OrganizationSettings = z.infer<typeof organizationSettingsSchema>
export type OrganizationSettingKey = keyof OrganizationSettings

/** DB の (key, value) 行。 */
export interface OrganizationSettingRow {
  key: string
  value: unknown
}

/**
 * DB の key-value 行を型付きの設定オブジェクトへ変換する。
 *
 * 未知の key は無視する（新しいバージョンで追加された設定が
 * 古いコードを壊さないようにするため）。
 * 値が不正な場合は既定値へフォールバックし、warnings に記録する。
 */
export function parseOrganizationSettings(rows: readonly OrganizationSettingRow[]): {
  settings: OrganizationSettings
  warnings: string[]
} {
  const raw: Record<string, unknown> = {}
  for (const row of rows) raw[row.key] = row.value

  const parsed = organizationSettingsSchema.safeParse(raw)
  if (parsed.success) return { settings: parsed.data, warnings: [] }

  // 不正な key を落として再パースする（1 つの壊れた設定で全体が落ちないように）
  const warnings: string[] = []
  const cleaned: Record<string, unknown> = { ...raw }

  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0])
    if (key in cleaned) {
      warnings.push(`organization_settings.${key} が不正なため既定値を使用します: ${issue.message}`)
      delete cleaned[key]
    }
  }

  const fallback = organizationSettingsSchema.safeParse(cleaned)
  if (!fallback.success) {
    // ここには到達しないはずだが、到達した場合は完全な既定値で復旧する
    warnings.push('organization_settings の解釈に失敗したため、すべて既定値を使用します。')
    return { settings: organizationSettingsSchema.parse({}), warnings }
  }

  return { settings: fallback.data, warnings }
}

/** 型付きの設定オブジェクトを DB 保存用の行へ変換する。 */
export function toSettingRows(settings: Partial<OrganizationSettings>): OrganizationSettingRow[] {
  return Object.entries(settings).map(([key, value]) => ({ key, value }))
}

/**
 * 検証済みの値から「その画面が実際に送ってきた項目」だけを取り出す。
 *
 * 【なぜ必要か】
 *   会社設定の画面は 7 つの区画に分かれていて、保存ボタンも区画ごとにある。
 *   検証には全体スキーマの .partial() を使うが、zod は渡されなかった項目にも
 *   .default() の値を入れて返す。検証結果をそのまま保存すると、
 *   「会社情報」を保存しただけでメール設定や端数処理まで既定値に戻り、
 *   他の区画の設定が消える。実際にこの事故が起きた。
 *
 *   端数処理が既定値に戻ると全請求書の金額がずれるため、実害が大きい。
 */
export function pickProvidedSettings<T extends Record<string, unknown>>(
  input: Record<string, unknown>,
  parsed: T,
): Partial<T> {
  return Object.fromEntries(Object.keys(input).map((key) => [key, parsed[key]])) as Partial<T>
}

/** 設定を空（＝すべて既定値）で作る。テストと seed で使う。 */
export function defaultOrganizationSettings(): OrganizationSettings {
  return organizationSettingsSchema.parse({})
}

export { paymentTermRuleSchema }

/**
 * 取引先のマスタを使うか。請求書を使う会社と、実績でクライアント（発注元）を記録する会社
 * （クライアントは取引先のマスタから選ぶ）。請求書を止めても、クライアントを使う会社では取引先を残す。
 */
export function partnersMasterEnabled(
  settings: Pick<OrganizationSettings, 'invoice_enabled' | 'performance_enabled' | 'performance_client_enabled'>,
): boolean {
  return settings.invoice_enabled || (settings.performance_enabled && settings.performance_client_enabled)
}
