import { BusinessTabs } from '@/components/business-tabs'
import { Field, Form, Select, TextInput } from '@/components/form'
import {
  createBusinessAction,
  createCarrierAction,
  createSiteAction,
  editBusinessAction,
} from '@/modules/performance/actions'
import { GENERIC_ITEM_LABELS, type PerformanceBusiness } from '@/modules/performance/domain/business'
import { PERFORMANCE_ITEMS } from '@/modules/performance/domain/performance'
import { WEEKDAY_LABELS, WEEKDAYS } from '@/modules/performance/domain/submission'
import type { Carrier, Site } from '@/modules/performance/repository'

import { BusinessDelete, CarrierRows, SiteRows } from './master-lists'

const MASTER_PATH = '/settings/performance'

/**
 * 実績のマスタの画面（表示だけ。データは page.tsx が読む）。
 *
 * 【事業ごとのタブ】（032・2026-10-24 利用者の指示）
 *   上のタブで事業を選び、その事業の「設定（階層の呼び名・項目）」「1 段目＋2 段目」「3 段目」を管理する。
 *   「＋ 事業を足す」で新しい事業を作ると、実績のすべての画面に事業のタブが増える。
 */
export function PerformanceMasterView({
  businesses,
  business,
  adding,
  carriers,
  sites,
  weeklyView,
}: {
  businesses: readonly PerformanceBusiness[]
  /** 選んでいる事業（事業がまだ無いときは null） */
  business: PerformanceBusiness | null
  /** 「事業を足す」を開いているか */
  adding: boolean
  /** 選んでいる事業の 1 段目＋2 段目 */
  carriers: readonly Carrier[]
  /** 選んでいる事業の 3 段目 */
  sites: readonly Site[]
  /** 週次の集計を使う会社か（使わない会社には週の区切りへの案内を出さない。ADR 0029） */
  weeklyView: boolean
}) {
  const showAdd = adding || business === null

  return (
    <main>
      <h1>実績のマスタ</h1>

      <p className="muted">
        実績を登録するための「事業」と、その中の選択肢（例: キャリア → 会社名 → 現場）を管理します。
        社員はここで登録したものから選ぶだけなので、名前の表記がばらつきません。
        この画面を使えるのは管理者とオーナーだけです。
      </p>

      <BusinessTabs
        businesses={businesses}
        selectedId={business?.id ?? ''}
        hrefFor={(id) => `${MASTER_PATH}?b=${id}`}
        extra={{ href: `${MASTER_PATH}?new=1`, label: '＋ 事業を足す', current: showAdd }}
      />

      {showAdd ? <AddBusinessPanel /> : <BusinessPanels business={business} carriers={carriers} sites={sites} weeklyView={weeklyView} />}
    </main>
  )
}

function AddBusinessPanel() {
  return (
    <section className="panel">
      <h2>事業を足す</h2>
      <p className="muted">
        事業ごとに、選択肢の段の呼び名と、件数を入れる項目を決めます。足すと、実績のすべての画面にこの事業のタブが増えます。
        項目は最大 10 個です。あとから名前を変えたり、足したりできます。
      </p>
      <Form action={createBusinessAction} submitLabel="事業を足す">
        <Field label="事業の名前" name="name" required hint="例: 携帯販売、保険、光回線">
          <TextInput name="name" required hint placeholder="例: 保険" />
        </Field>
        <Field label="1 段目の呼び名" name="level1_label" required hint="一番大きなくくり。例: キャリア、保険会社、メーカー">
          <TextInput name="level1_label" required hint placeholder="例: 保険会社" />
        </Field>
        <Field label="2 段目の呼び名（使わないなら空欄）" name="level2_label" hint="1 段目の中を分けるときだけ。例: 会社名（代理店）">
          <TextInput name="level2_label" hint placeholder="例: 代理店" />
        </Field>
        <Field label="3 段目の呼び名" name="level3_label" required hint="社員が実績を入れるときに最後に選ぶもの。例: 現場、商品、店舗">
          <TextInput name="level3_label" required hint placeholder="例: 商品" />
        </Field>
        <fieldset className="field">
          <legend>
            件数を入れる項目<span className="required"> ※1 つ以上</span>
          </legend>
          <p className="hint">使う項目にだけ名前を入れてください（空欄の行は使いません）。</p>
          <div className="business-item-inputs">
            {PERFORMANCE_ITEMS.map((item, index) => (
              <input
                key={item}
                name={`label_${item}`}
                placeholder={index === 0 ? '例: 契約件数' : GENERIC_ITEM_LABELS[item]}
                aria-label={`${index + 1} 番目の項目の名前`}
                maxLength={20}
              />
            ))}
          </div>
          <p className="hint">
            生産性（件数 ÷ 稼働人日）と案件数は、はじめは入れた項目すべてで数えます。足したあとの「事業の設定」で変えられます。
          </p>
        </fieldset>
      </Form>
    </section>
  )
}

function BusinessPanels({
  business,
  carriers,
  sites,
  weeklyView,
}: {
  business: PerformanceBusiness
  carriers: readonly Carrier[]
  sites: readonly Site[]
  weeklyView: boolean
}) {
  const { levels, itemSet, rule } = business
  const parentTitle = levels.level2 === null ? levels.level1 : `${levels.level1}（${levels.level2}）`
  const rowTitle = levels.level2 === null ? levels.level1 : `${levels.level1}と${levels.level2}`
  const activeCarriers = carriers.filter((carrier) => carrier.isActive)

  const carrierOptions = [
    { value: '', label: '選択してください' },
    ...activeCarriers.map((carrier) => ({ value: carrier.id, label: carrier.label })),
  ]
  const weekdayOptions = [
    { value: '', label: '選択してください' },
    ...WEEKDAYS.map((day) => ({ value: day, label: `${WEEKDAY_LABELS[day]}曜日` })),
  ]

  return (
    <>
      {/* ── 事業の設定（032） ─────────────────────────────── */}
      <section className="panel">
        <h2>事業の設定（{business.name}）</h2>
        <p className="muted">
          段の呼び名と、件数を入れる項目を決めます。使わないようにした項目は、入力画面・集計・CSV に出なくなります
          （それまでの件数は残り、使うに戻すとまた出ます）。
        </p>
        <Form action={editBusinessAction} submitLabel="事業の設定を保存する">
          <input type="hidden" name="business_id" value={business.id} />
          <Field label="事業の名前" name="name" required>
            <TextInput name="name" required defaultValue={business.name} />
          </Field>
          <div className="business-levels">
            <Field label="1 段目" name="level1_label" required>
              <TextInput name="level1_label" required defaultValue={levels.level1} />
            </Field>
            <Field label="2 段目（使わないなら空欄）" name="level2_label">
              <TextInput name="level2_label" defaultValue={levels.level2 ?? ''} />
            </Field>
            <Field label="3 段目" name="level3_label" required>
              <TextInput name="level3_label" required defaultValue={levels.level3} />
            </Field>
          </div>
          <Field label="タブの並び順" name="sort_order" hint="小さいほど左に出ます。">
            <TextInput name="sort_order" type="number" defaultValue={business.sortOrder} hint />
          </Field>

          <div className="table-scroll">
            <table className="compact business-items">
              <thead>
                <tr>
                  <th>使う</th>
                  <th>項目の名前</th>
                  <th>生産性に入れる</th>
                  <th>案件数に入れる</th>
                  <th>「のみ」で見る</th>
                </tr>
              </thead>
              <tbody>
                {PERFORMANCE_ITEMS.map((item, index) => {
                  const used = itemSet.visible.includes(item)
                  return (
                    <tr key={item}>
                      <td>
                        <label className="choice">
                          <input type="checkbox" name={`use_${item}`} value="on" defaultChecked={used} />
                          <span>{index + 1}</span>
                        </label>
                      </td>
                      <td>
                        <input
                          name={`label_${item}`}
                          defaultValue={used ? itemSet.labels[item] : ''}
                          placeholder={used ? itemSet.labels[item] : GENERIC_ITEM_LABELS[item]}
                          aria-label={`${index + 1} 番目の項目の名前`}
                          maxLength={20}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          name={`prod_${item}`}
                          value="on"
                          defaultChecked={rule.productivityItems.includes(item)}
                          aria-label={`${index + 1} 番目を生産性に入れる`}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          name={`case_${item}`}
                          value="on"
                          defaultChecked={rule.caseItems.includes(item)}
                          aria-label={`${index + 1} 番目を案件数に入れる`}
                        />
                      </td>
                      <td>
                        <input
                          type="radio"
                          name="focus_item"
                          value={item}
                          defaultChecked={rule.focusItem === item}
                          aria-label={`${index + 1} 番目だけの生産性も見る`}
                        />
                      </td>
                    </tr>
                  )
                })}
                <tr>
                  <td colSpan={4} className="muted">「のみ」で見ない</td>
                  <td>
                    <input type="radio" name="focus_item" value="" defaultChecked={rule.focusItem === null} aria-label="「のみ」で見ない" />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="hint">
            「生産性」は、チェックした項目の件数の合計 ÷ 稼働人日です。「案件数」は、チェックした項目の件数の合計です。
            「のみ」を選ぶと、集計の画面で「All」と「〇〇のみ」を切り替えられます（携帯販売の「MNPのみ」）。
            項目を足したら、下の「{rowTitle}」で、その項目を扱う行にチェックを入れると入力画面に出ます。
          </p>
        </Form>
        <BusinessDelete id={business.id} name={business.name} />
      </section>

      {/* ── 1 段目＋2 段目 ─────────────────────────────────── */}
      <section className="panel">
        <h2>{rowTitle}</h2>
        <p className="muted">
          {levels.level2 === null ? (
            <>{levels.level1}を登録します。同じ名前は登録できません。</>
          ) : (
            <>
              {levels.level1}と{levels.level2}の組み合わせを登録します。<strong>両方が同じときだけ</strong>
              重複として断ります（同じ{levels.level1}でも{levels.level2}が違えば別に登録できます）。
            </>
          )}
          行ごとに「どの項目を使うか」を決められるので、扱わない項目は入力画面に出なくなります。
        </p>

        <h3 style={{ fontSize: '1rem', marginTop: 20 }}>{rowTitle}を追加する</h3>
        <Form action={createCarrierAction} submitLabel="追加する">
          <input type="hidden" name="business_id" value={business.id} />
          <Field label={levels.level1} name="code" required hint="後から変更できません（変えたいときは新しく追加し、古いものを削除します）。">
            <TextInput name="code" required hint />
          </Field>
          {levels.level2 !== null && (
            <Field label={levels.level2} name="name" required hint="あとから変更できます。">
              <TextInput name="name" required hint />
            </Field>
          )}
          <Field label="表示順" name="sort_order" hint="小さいほど先に出ます。空欄なら末尾に追加します。">
            <TextInput name="sort_order" type="number" hint />
          </Field>
          <fieldset className="field">
            <legend>
              使う項目<span className="required"> ※必須</span>
            </legend>
            <div className="choice-group">
              {itemSet.visible.map((item) => (
                <label key={item} className="choice">
                  <input type="checkbox" name={`uses_${item}`} value="on" defaultChecked />
                  <span>{itemSet.labels[item]}</span>
                </label>
              ))}
            </div>
            <p className="hint">選ばなかった項目は、この行を選んだときに入力欄が出ません。</p>
          </fieldset>
        </Form>

        <h3 style={{ fontSize: '1rem', marginTop: 28 }}>
          登録済み（{carriers.length} 件）
        </h3>
        <CarrierRows carriers={carriers} itemSet={itemSet} levels={levels} />

        <p className="muted">
          「有効」のチェックを外すと、入力画面の選択肢から外れます（過去の実績は残ります）。
          「削除」すると、<strong>その下の{levels.level3}と、それらで登録した過去の実績もすべて消えます</strong>（元に戻せません）。
        </p>
      </section>

      {/* ── 3 段目 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>{levels.level3}</h2>
        <p className="muted">
          {levels.level3}は{parentTitle}ごとに登録します。<strong>全部の段が同じときだけ</strong>重複として断ります。
          週次の集計のために、{levels.level3}ごとに「週のはじまり」の曜日を入れてください。
        </p>

        {activeCarriers.length === 0 ? (
          <p className="notice" role="status">
            先に{rowTitle}を登録してください。{levels.level3}はその下に紐づきます。
          </p>
        ) : (
          <>
            <h3 style={{ fontSize: '1rem', marginTop: 20 }}>{levels.level3}を追加する</h3>
            <Form action={createSiteAction} submitLabel="追加する">
              <Field label={parentTitle} name="carrier_id" required>
                <Select name="carrier_id" options={carrierOptions} />
              </Field>
              <Field label={`${levels.level3}の名前`} name="name" required hint="社員が選ぶときに見える名前です。">
                <TextInput name="name" required hint />
              </Field>
              <Field label="週のはじまり" name="week_start" required hint="週次の集計で、1 週間が始まる曜日です。">
                <Select name="week_start" options={weekdayOptions} />
              </Field>
            </Form>
          </>
        )}

        <h3 style={{ fontSize: '1rem', marginTop: 28 }}>
          登録済みの{levels.level3}（{sites.length} 件）
        </h3>
        <SiteRows sites={sites} carriers={carriers} levels={levels} weeklyView={weeklyView} />

        <p className="muted">
          名前を変えると、過去の実績の表示も新しい名前になります（変更は監査ログに残ります）。
          「削除」すると、<strong>その{levels.level3}で登録した過去の実績も消えます</strong>（元に戻せません）。
        </p>
      </section>
    </>
  )
}
