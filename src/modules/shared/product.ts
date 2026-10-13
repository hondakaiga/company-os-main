/**
 * サービス（製品）そのものの名前。
 *
 * 【会社ごとの値ではない】
 *   会社名・ロゴなど会社ごとに変わる値は organization_settings に置く（CLAUDE.md 2-1）。
 *   ここはどの会社に入れても同じ「このサービスの名前」なので、コードに 1 か所だけ置く。
 *   名前が決まったら、ここと public/ のロゴ画像（PRODUCT_LOGO_SRC）だけを差し替える。
 */
export const PRODUCT_NAME = 'Company OS'

/**
 * 上の帯の左端に出すロゴ画像（public/ からの道筋）。
 * null のあいだは、名前の頭文字を丸い角の四角に入れて代わりにする（枠だけ確保しておく）。
 */
export const PRODUCT_LOGO_SRC: string | null = null
