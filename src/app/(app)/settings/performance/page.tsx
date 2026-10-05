import { redirect } from 'next/navigation'

import { Field, Form, Select, TextInput } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { createCarrierAction, createSiteAction } from '@/modules/performance/actions'
import { PERFORMANCE_ITEM_LABELS, PERFORMANCE_ITEMS } from '@/modules/performance/domain/performance'
import { listCarriers, listSites } from '@/modules/performance/repository'

import { CarrierRows, SiteRows } from './master-lists'

export const metadata = { title: '実績のマスタ | Company OS' }

/**
 * 実績のキャリアと現場のマスタ。
 *
 * 【1 画面に 2 つ入れる理由】
 *   どちらも導入時に一度登録したら、あとは現場が増えたときだけ触る。
 *   設定メニューの項目を 2 つ増やすより、1 画面に 2 パネル置くほうが探しやすい
 *   （会社設定が 7 パネルを 1 画面に収めているのと同じ）。
 *
 * 【初期データを入れない】
 *   キャリア名は会社によって違うため、新規顧客の構築 SQL には何も書かない。
 *   使う会社がこの画面から登録する。
 */
export default async function PerformanceMasterPage() {
  const context = await requireMember()

  // 実績管理を使わない会社ではこの画面を開かせない
  if (!context.settings.performance_enabled) redirect('/settings/no-permission')
  if (!can(context.role, 'master.manage')) redirect('/settings/no-permission')

  const [carriers, sites] = await Promise.all([
    listCarriers(context.organizationId),
    listSites(context.organizationId),
  ])

  const activeCarriers = carriers.filter((carrier) => carrier.isActive)

  const carrierOptions = [
    { value: '', label: '選択してください' },
    ...activeCarriers.map((carrier) => ({ value: carrier.id, label: carrier.name })),
  ]

  return (
    <main>
      <h1>実績のマスタ</h1>

      <p className="muted">
        実績を登録するために必要なキャリアと現場を管理します。
        スタッフはここで登録したものから選ぶだけなので、名前の表記がばらつきません。
      </p>

      {/* ── キャリア ─────────────────────────────────────── */}
      <section className="panel">
        <h2>キャリア</h2>

        <p className="muted">
          扱うキャリアを登録します。キャリアごとに「どの実績項目を使うか」を決められるので、
          扱わない項目は入力画面に出なくなります。
        </p>

        <h3 style={{ fontSize: '1rem', marginTop: 20 }}>キャリアを追加する</h3>
        <Form action={createCarrierAction} submitLabel="追加する">
          <Field
            label="コード"
            name="code"
            required
            hint="英小文字・数字・アンダースコアのみ（例: docomo）。CSV の突き合わせに使うため、後から変更できません。"
          >
            <TextInput name="code" required hint placeholder="docomo" />
          </Field>

          <Field label="表示名" name="name" required>
            <TextInput name="name" required placeholder="docomo" />
          </Field>

          <Field label="表示順" name="sort_order" hint="小さいほど先に出ます。空欄なら末尾に追加します。">
            <TextInput name="sort_order" type="number" hint />
          </Field>

          <fieldset className="field">
            <legend>
              このキャリアで使う実績項目<span className="required"> ※必須</span>
            </legend>
            <div className="choice-group">
              {PERFORMANCE_ITEMS.map((item) => (
                <label key={item} className="choice">
                  {/* 追加時の既定は MNP・新規・UP（どのキャリアでも扱う 3 つ） */}
                  <input
                    type="checkbox"
                    name={`uses_${item}`}
                    value="on"
                    defaultChecked={item === 'mnp' || item === 'new' || item === 'up'}
                  />
                  <span>{PERFORMANCE_ITEM_LABELS[item]}</span>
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
          登録済みのキャリア（{carriers.length} 件）
        </h3>
        <CarrierRows carriers={carriers} />

        <p className="muted">
          キャリアは削除しません。過去の実績が参照しているためです。
          使わなくなったキャリアは「有効」のチェックを外すと、入力画面の選択肢から外れます。
        </p>
      </section>

      {/* ── 現場 ─────────────────────────────────────────── */}
      <section className="panel">
        <h2>現場</h2>

        <p className="muted">
          現場はキャリアごとに登録します。
          <strong>同じ名前でもキャリアが違えば別の現場</strong>として扱えます（「現場A / docomo」と「現場A / KDDI」）。
        </p>

        {activeCarriers.length === 0 ? (
          <p className="notice" role="status">
            先にキャリアを登録してください。現場はキャリアに紐づきます。
          </p>
        ) : (
          <>
            <h3 style={{ fontSize: '1rem', marginTop: 20 }}>現場を追加する</h3>
            <Form action={createSiteAction} submitLabel="追加する">
              <Field label="キャリア" name="carrier_id" required>
                <Select name="carrier_id" options={carrierOptions} />
              </Field>

              <Field label="現場名" name="name" required hint="スタッフが選ぶときに見える名前です。">
                <TextInput name="name" required hint />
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
        </p>
      </section>
    </main>
  )
}
