import { Field, Form, Select, TextInput } from '@/components/form'
import { updatePerformanceItems } from '@/modules/organizations/actions'
import { createCarrierAction, createSiteAction } from '@/modules/performance/actions'
import {
  EXTRA_ITEMS,
  PERFORMANCE_ITEM_LABELS,
  PERFORMANCE_ITEMS,
  type ItemSettings,
} from '@/modules/performance/domain/performance'
import { WEEKDAY_LABELS, WEEKDAYS } from '@/modules/performance/domain/submission'
import type { Carrier, Site } from '@/modules/performance/repository'

import { CarrierRows, SiteRows } from './master-lists'

/** 実績のマスタの画面（表示だけ。データは page.tsx が読む）。 */
export function PerformanceMasterView({
  carriers,
  sites,
  itemSet,
  canEditItems,
}: {
  carriers: readonly Carrier[]
  sites: readonly Site[]
  itemSet: ItemSettings
  /** 実績項目を変えられるか（会社設定なのでオーナーのみ） */
  canEditItems: boolean
}) {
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
    <main>
      <h1>実績のマスタ</h1>

      <p className="muted">
        実績を登録するために必要な「キャリア → 会社名 → 現場」を管理します。
        スタッフはここで登録したものから選ぶだけなので、名前の表記がばらつきません。
        この画面を使えるのは管理者とオーナーだけです。
      </p>

      {/* ── 実績項目（030） ─────────────────────────────── */}
      <section className="panel">
        <h2>実績項目</h2>
        <p className="muted">
          社員が件数を入れる項目です。名前を変える・使わないようにする・追加する（最大 10 項目）ことができます。
          使わないようにした項目は、入力画面・集計・CSV に出なくなります（それまでの件数は残り、使うに戻すとまた出ます）。
          「生産性」は 1 番目と 2 番目の項目、「案件数」は 1〜3 番目の項目で数えます。
        </p>
        {canEditItems ? (
          <Form action={updatePerformanceItems} submitLabel="実績項目を保存する">
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>使う</th>
                    <th>名前</th>
                  </tr>
                </thead>
                <tbody>
                  {PERFORMANCE_ITEMS.map((item, index) => {
                    const isExtra = EXTRA_ITEMS.includes(item)
                    return (
                      <tr key={item}>
                        <td>
                          <label className="choice">
                            <input
                              type="checkbox"
                              name={`use_${item}`}
                              value="on"
                              defaultChecked={itemSet.visible.includes(item)}
                            />
                            <span>{isExtra ? `追加 ${index - 5}` : `${index + 1}`}</span>
                          </label>
                        </td>
                        <td>
                          <input
                            name={`label_${item}`}
                            defaultValue={
                              isExtra && !itemSet.visible.includes(item) &&
                              itemSet.labels[item] === PERFORMANCE_ITEM_LABELS[item]
                                ? ''
                                : itemSet.labels[item]
                            }
                            placeholder={isExtra ? '例: 機種変更' : PERFORMANCE_ITEM_LABELS[item]}
                            aria-label={`${index + 1} 番目の項目の名前`}
                            maxLength={20}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="hint">
              項目を追加するときは、「追加」の行に名前を入れて「使う」にチェックを入れます。
              追加した項目は、下の「キャリアと会社名」で、その項目を扱う組み合わせにチェックを入れると入力画面に出ます。
            </p>
          </Form>
        ) : (
          <p className="notice" role="status">
            いまの項目: {itemSet.visible.map((item) => itemSet.labels[item]).join('・')}。
            項目の名前や追加は、オーナーが行います。
          </p>
        )}
      </section>

      {/* ── キャリア ─────────────────────────────────────── */}
      <section className="panel">
        <h2>キャリアと会社名</h2>

        <p className="muted">
          キャリアと会社名の組み合わせを登録します。<strong>キャリアと会社名の両方が同じときだけ</strong>
          重複として断ります（同じキャリアでも会社名が違えば別に登録できます）。
          組み合わせごとに「どの実績項目を使うか」を決められるので、扱わない項目は入力画面に出なくなります。
        </p>

        <h3 style={{ fontSize: '1rem', marginTop: 20 }}>キャリアと会社名を追加する</h3>
        <Form action={createCarrierAction} submitLabel="追加する">
          <Field
            label="キャリア"
            name="code"
            required
            hint="例: docomo。後から変更できません（変えたいときは新しく追加し、古いものを削除します）。"
          >
            <TextInput name="code" required hint placeholder="docomo" />
          </Field>

          <Field label="会社名" name="name" required hint="あとから変更できます。">
            <TextInput name="name" required hint placeholder="株式会社○○" />
          </Field>

          <Field label="表示順" name="sort_order" hint="小さいほど先に出ます。空欄なら末尾に追加します。">
            <TextInput name="sort_order" type="number" hint />
          </Field>

          <fieldset className="field">
            <legend>
              このキャリアで使う実績項目<span className="required"> ※必須</span>
            </legend>
            <div className="choice-group">
              {itemSet.visible.map((item) => (
                <label key={item} className="choice">
                  {/* 追加時の既定は MNP・新規・UP（どのキャリアでも扱う 3 つ） */}
                  <input
                    type="checkbox"
                    name={`uses_${item}`}
                    value="on"
                    defaultChecked={item === 'mnp' || item === 'new' || item === 'up'}
                  />
                  <span>{itemSet.labels[item]}</span>
                </label>
              ))}
            </div>
            <p className="hint">
              クレカ・でんき・光は扱うキャリアだけで選んでください。
              選ばなかった項目は、そのキャリアを選んだときに入力欄が出ません。
            </p>
          </fieldset>
        </Form>

        <h3 style={{ fontSize: '1rem', marginTop: 28 }}>
          登録済みのキャリアと会社名（{carriers.length} 件）
        </h3>
        <CarrierRows carriers={carriers} itemSet={itemSet} />

        <p className="muted">
          「有効」のチェックを外すと、入力画面の選択肢から外れます（過去の実績は残ります）。
          「削除」すると、<strong>その下の現場と、それらで登録した過去の実績もすべて消えます</strong>（元に戻せません）。
        </p>
      </section>

      {/* ── 現場 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>現場</h2>

        <p className="muted">
          現場はキャリアと会社名の組み合わせごとに登録します。
          <strong>キャリア・会社名・現場の 3 つが全部同じときだけ</strong>重複として断ります（どれか 1 つでも違えば登録できます）。
          週次の集計のために、現場ごとに「週のはじまり」の曜日を入れてください。
        </p>

        {activeCarriers.length === 0 ? (
          <p className="notice" role="status">
            先にキャリアと会社名を登録してください。現場はその組み合わせに紐づきます。
          </p>
        ) : (
          <>
            <h3 style={{ fontSize: '1rem', marginTop: 20 }}>現場を追加する</h3>
            <Form action={createSiteAction} submitLabel="追加する">
              <Field label="キャリア（会社名）" name="carrier_id" required>
                <Select name="carrier_id" options={carrierOptions} />
              </Field>

              <Field label="現場名" name="name" required hint="スタッフが選ぶときに見える名前です。">
                <TextInput name="name" required hint />
              </Field>

              <Field
                label="週のはじまり"
                name="week_start"
                required
                hint="週次の集計で、この現場の 1 週間が始まる曜日です（キャリアごとに違うことがあります）。"
              >
                <Select name="week_start" options={weekdayOptions} />
              </Field>
            </Form>
          </>
        )}

        <h3 style={{ fontSize: '1rem', marginTop: 28 }}>
          登録済みの現場（{sites.length} 件）
        </h3>
        <SiteRows sites={sites} carriers={carriers} />

        <p className="muted">
          現場名を変えると、過去の実績の表示も新しい名前になります。
          店舗名が変わった場合はそのまま変更してください（変更は監査ログに残ります）。
          「削除」すると、<strong>その現場で登録した過去の実績も消えます</strong>（元に戻せません）。
        </p>
      </section>
    </main>
  )
}
