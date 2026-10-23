'use client'

/**
 * キャリアと現場の一覧（行ごとに独立したフォーム）。
 *
 * 【行ごとにフォームを分ける理由】
 *   1 つの大きなフォームにすると、1 行直すために全行を送ることになり、
 *   他の人が同時に別の行を直していたら上書きしてしまう。
 *   既存の「経費の分類」の画面と同じ作り（.row-actions）。
 */

import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  deleteCarrierAction,
  deleteSiteAction,
  editCarrierAction,
  editSiteAction,
} from '@/modules/performance/actions'
import {
  PERFORMANCE_ITEMS,
  type ItemSettings,
} from '@/modules/performance/domain/performance'
import { WEEKDAY_LABELS, WEEKDAYS } from '@/modules/performance/domain/submission'
import type { Carrier, Site } from '@/modules/performance/repository'
import { IDLE, type ActionResult } from '@/modules/shared/action-result'

function SaveButton({ label = '更新' }: { label?: string }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '保存中…' : label}
    </button>
  )
}

function DeleteButton() {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button danger" disabled={pending}>
      {pending ? '削除中…' : '削除'}
    </button>
  )
}

/**
 * 行の削除。過去の実績も消える（029）ので、確認のチェックを入れたときだけ送れる。
 */
function DeleteForm({
  action,
  idName,
  id,
  label,
  note,
}: {
  action: (formData: FormData) => void
  idName: 'site_id' | 'carrier_id'
  id: string
  label: string
  note: string
}) {
  return (
    <details className="row-delete">
      <summary>削除する</summary>
      <form action={action} className="row-actions">
        <input type="hidden" name={idName} value={id} />
        <p className="hint">{note}</p>
        <label className="choice">
          <input type="checkbox" name="confirm" value="on" required />
          <span>「{label}」と、過去の実績も消えることを確認しました</span>
        </label>
        <DeleteButton />
      </form>
    </details>
  )
}

function Message({ state }: { state: ActionResult }) {
  if (state.status === 'idle' || state.message === undefined) return null
  return (
    <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
      {state.message}
    </p>
  )
}

export function CarrierRows({
  carriers,
  itemSet,
}: {
  carriers: readonly Carrier[]
  itemSet: ItemSettings
}) {
  const [state, formAction] = useActionState(editCarrierAction, IDLE)
  const [deleteState, deleteAction] = useActionState(deleteCarrierAction, IDLE)

  if (carriers.length === 0) {
    return (
      <>
        <Message state={deleteState} />
        <p className="muted">まだ登録していません。上のフォームから追加してください。</p>
      </>
    )
  }

  return (
    <>
      <Message state={state} />
      <Message state={deleteState} />

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>順</th>
              <th>キャリア</th>
              <th>会社名</th>
              <th>使う項目</th>
              <th>状態</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {carriers.map((carrier) => (
              <tr key={carrier.id} className={carrier.isActive ? undefined : 'inactive'}>
                <td>{carrier.sortOrder}</td>
                <td>
                  <code>{carrier.code}</code>
                </td>
                <td>{carrier.name}</td>
                <td>
                  {itemSet.visible.filter((item) => carrier.usage[item])
                    .map((item) => itemSet.labels[item])
                    .join('・')}
                </td>
                <td>
                  <span className="badge">{carrier.isActive ? '有効' : '無効'}</span>
                </td>
                <td>
                  <form action={formAction} className="row-actions">
                    <input type="hidden" name="carrier_id" value={carrier.id} />

                    <input
                      name="name"
                      defaultValue={carrier.name}
                      aria-label={`${carrier.code} の会社名`}
                      style={{ width: 120 }}
                    />
                    <input
                      name="sort_order"
                      type="number"
                      defaultValue={carrier.sortOrder}
                      aria-label={`${carrier.code} の表示順`}
                      style={{ width: 72 }}
                    />

                    {PERFORMANCE_ITEMS.map((item) =>
                      itemSet.visible.includes(item) ? (
                        <label key={item} className="choice">
                          <input
                            type="checkbox"
                            name={`uses_${item}`}
                            value="on"
                            defaultChecked={carrier.usage[item]}
                          />
                          <span>{itemSet.labels[item]}</span>
                        </label>
                      ) : (
                        // 使わない項目は画面に出さないが、チェックの状態は保ったまま送る
                        carrier.usage[item] && (
                          <input key={item} type="hidden" name={`uses_${item}`} value="on" />
                        )
                      ),
                    )}

                    <label className="choice">
                      <input
                        type="checkbox"
                        name="is_active"
                        value="on"
                        defaultChecked={carrier.isActive}
                      />
                      <span>有効</span>
                    </label>

                    <SaveButton />
                  </form>
                  <DeleteForm
                    action={deleteAction}
                    idName="carrier_id"
                    id={carrier.id}
                    label={carrier.label}
                    note="この組み合わせの下の現場と、それらで登録した過去の実績もすべて削除します。元に戻せません。"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

export function SiteRows({
  sites,
  carriers,
}: {
  sites: readonly Site[]
  carriers: readonly Carrier[]
}) {
  const [state, formAction] = useActionState(editSiteAction, IDLE)
  const [deleteState, deleteAction] = useActionState(deleteSiteAction, IDLE)

  const carrierName = (carrierId: string): string =>
    carriers.find((carrier) => carrier.id === carrierId)?.label ?? '（不明なキャリア）'

  if (sites.length === 0) {
    return (
      <>
        <Message state={deleteState} />
        <p className="muted">まだ現場を登録していません。上のフォームから追加してください。</p>
      </>
    )
  }

  return (
    <>
      <Message state={state} />
      <Message state={deleteState} />

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>キャリア（会社名）</th>
              <th>現場名</th>
              <th>週のはじまり</th>
              <th>状態</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {sites.map((site) => (
              <tr key={site.id} className={site.isActive ? undefined : 'inactive'}>
                <td>{carrierName(site.carrierId)}</td>
                <td>{site.name}</td>
                <td>
                  {site.weekStart === null ? (
                    <span className="warning">未設定（週次の集計に出ません）</span>
                  ) : (
                    `${WEEKDAY_LABELS[site.weekStart]}曜日`
                  )}
                </td>
                <td>
                  <span className="badge">{site.isActive ? '有効' : '無効'}</span>
                </td>
                <td>
                  <form action={formAction} className="row-actions">
                    <input type="hidden" name="site_id" value={site.id} />

                    <input
                      name="name"
                      defaultValue={site.name}
                      aria-label={`${site.name} の名前`}
                      style={{ width: 180 }}
                    />

                    <select
                      name="week_start"
                      defaultValue={site.weekStart ?? ''}
                      aria-label={`${site.name} の週のはじまり`}
                      required
                    >
                      <option value="">週のはじまり</option>
                      {WEEKDAYS.map((day) => (
                        <option key={day} value={day}>
                          {WEEKDAY_LABELS[day]}曜日
                        </option>
                      ))}
                    </select>

                    <label className="choice">
                      <input
                        type="checkbox"
                        name="is_active"
                        value="on"
                        defaultChecked={site.isActive}
                      />
                      <span>有効</span>
                    </label>

                    <SaveButton />
                  </form>
                  <DeleteForm
                    action={deleteAction}
                    idName="site_id"
                    id={site.id}
                    label={`${site.name}（${carrierName(site.carrierId)}）`}
                    note="この現場で登録した過去の実績も削除します。元に戻せません。"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted">
        キャリア（会社名）は後から変更できません。別のキャリアの現場として扱いたい場合は、新しく追加してください。
        過去の実績は「どの現場のどのキャリアで取ったか」で記録されているためです。
      </p>
    </>
  )
}
