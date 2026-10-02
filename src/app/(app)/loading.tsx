import { SkeletonPanel } from '@/components/skeleton'

/**
 * 画面を切り替えている間に出す仮の表示。
 *
 * 【なぜ置くか】
 *   このファイルがないと、次の画面のデータが揃うまでブラウザは前の画面を出したままになる。
 *   利用者から見ると「押したのに何も起きない」時間（0.3〜1.5 秒）が生まれ、
 *   二度押しの原因にもなる。
 *   このファイルを置くと、押した瞬間に上部の見出しと枠が出て、
 *   中身だけが後から入る。待ち時間そのものは同じでも、止まって見えなくなる。
 *
 *   Next.js の App Router は (app) 配下のすべての画面でこれを使う。
 */
export default function Loading() {
  return (
    <main aria-busy="true">
      <p className="muted" role="status">
        読み込んでいます…
      </p>
      <SkeletonPanel lines={3} />
      <SkeletonPanel lines={5} />
    </main>
  )
}
