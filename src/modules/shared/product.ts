/**
 * サービス（製品）そのものの名前とロゴ。
 *
 * 【会社ごとの値ではない】
 *   会社名など会社ごとに変わる値は organization_settings に置く（CLAUDE.md 2-1）。
 *   ここはどの会社に入れても同じ「このサービスの名前」なので、コードに 1 か所だけ置く。
 *
 * 【2026-10-26 名前とロゴが決まった】
 *   サービス名は Rakumy。ロゴの原本は assets/brand/、画面で使う大きさに切り出したものは public/brand/。
 *   画面の色（globals.css の --brand 系）は、このロゴの紺と青〜シアン〜ミントに合わせている。
 */
export const PRODUCT_NAME = 'Rakumy'

/** ロゴ（シンボル＋文字）。白い地・明るい地で使う（紺の文字） */
export const PRODUCT_LOGO_SRC = '/brand/rakumy-logo.png'

/** ロゴ（シンボル＋白い文字）。上の帯など、紺の地で使う */
export const PRODUCT_LOGO_ON_DARK_SRC = '/brand/rakumy-logo-white.png'

/** シンボルだけ（R の形）。狭い場所で使う */
export const PRODUCT_MARK_SRC = '/brand/rakumy-mark.png'

/** ロゴ画像の縦横比（幅 ÷ 高さ）。img の width / height に使い、読み込み中の跳ねを防ぐ */
export const PRODUCT_LOGO_RATIO = 565 / 160
