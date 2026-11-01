'use client'

/**
 * キャリアと現場の一覧（行ごとに独立したフォーム）。
 *
 * 【行ごとにフォームを分ける理由】
 *   1 つの大きなフォームにすると、1 行直すために全行を送ることになり、
 *   他の人が同時に別の行を直していたら上書きしてしまう。
 *   既存の「経費の分類」の画面と同じ作り（.row-actions）。
 */

import Link from 'next/link'
import { useActionState } from 'react'
import { useFormStatus } from 'react-dom'

import {
  deleteBusinessAction,
  deleteCarrierAction,
  deleteSiteAction,
  editCarrierAction,
  editSiteAction,
} from '@/modules/performance/actions'
import type { BusinessLevels } from '@/modules/performance/domain/business'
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
  idName: 'site_id' | 'carrier_id' | 'business_id'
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
  levels,
}: {
  carriers: readonly Carrier[]
  itemSet: ItemSettings
  levels: BusinessLevels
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
              <th>{levels.level1}</th>
              {levels.level2 !== null && <th>{levels.level2}</th>}
              <th>使う項目</th>
              <th>状態</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {carriers.map((carrier) => (
              <tr key={carrier.id} className={carrier.isActive ? undefined : 'inactive'}>
                {/* スマホのカードでは、順は下の入力欄で見るので出さず、1 段目を題にする */}
                <td className="mobile-hide">{carrier.sortOrder}</td>
                <td className="card-title">{carrier.code}</td>
                {levels.level2 !== null && <td>{carrier.name}</td>}
                <td>
                  {itemSet.visible.filter((item) => carrier.usage[item])
                    .map((item) => itemSet.labels[item])
                    .join('・')}
                </td>
                <td>
                  <span className="badge">{carrier.isActive ? '有効' : '無効'}</span>
                </td>
                <td>
                  <form data-action-status={state.status} action={formAction} className="row-actions">
                    <input type="hidden" name="carrier_id" value={carrier.id} />

                    {levels.level2 !== null && (
                      <label className="inline-field">
                        <span className="inline-field-label">{levels.level2}</span>
                        <input
                          name="name"
                          defaultValue={carrier.name}
                          aria-label={`${carrier.code} の${levels.level2}`}
                          style={{ width: 120 }}
                        />
                      </label>
                    )}
                    <label className="inline-field is-narrow">
                      <span className="inline-field-label">表示順</span>
                      <input
                        name="sort_order"
                        type="number"
                        defaultValue={carrier.sortOrder}
                        aria-label={`${carrier.code} の表示順`}
                        style={{ width: 72 }}
                      />
                    </label>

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
                    note={`この行の下の${levels.level3}と、それらで登録した過去の実績もすべて削除します。元に戻せません。`}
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
  levels,
  weeklyView = true,
}: {
  sites: readonly Site[]
  carriers: readonly Carrier[]
  levels: BusinessLevels
  /** 週次の集計を使う会社か。使うときは、週ごとに区切りを直す画面への案内を出す */
  weeklyView?: boolean
}) {
  const parentTitle = levels.level2 === null ? levels.level1 : `${levels.level1}（${levels.level2}）`
  const [state, formAction] = useActionState(editSiteAction, IDLE)
  const [deleteState, deleteAction] = useActionState(deleteSiteAction, IDLE)

  const carrierName = (carrierId: string): string =>
    carriers.find((carrier) => carrier.id === carrierId)?.label ?? `（不明な${levels.level1}）`

  if (sites.length === 0) {
    return (
      <>
        <Message state={deleteState} />
        <p className="muted">まだ{levels.level3}を登録していません。上のフォームから追加してください。</p>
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
              <th>{parentTitle}</th>
              <th>{levels.level3}</th>
              <th>週のはじまり</th>
              <th>状態</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {sites.map((site) => (
              <tr key={site.id} className={site.isActive ? undefined : 'inactive'}>
                <td>{carrierName(site.carrierId)}</td>
                {/* スマホのカードでは、現場の名前を題にする */}
                <td className="card-title">{site.name}</td>
                <td>
                  {site.weekStart === null ? (
                    <span className="warning">未設定（週次の集計に出ません）</span>
                  ) : (
                    <>
                      {WEEKDAY_LABELS[site.weekStart]}曜日
                      {weeklyView && (
                        <div>
                          <Link href={`/performance/weekly/periods?site=${site.id}`} className="hint">
                            週ごとに区切りを直す
                          </Link>
                        </div>
                      )}
                    </>
                  )}
                </td>
                <td>
                  <span className="badge">{site.isActive ? '有効' : '無効'}</span>
                </td>
                <td>
                  <form data-action-status={state.status} action={formAction} className="row-actions">
                    <input type="hidden" name="site_id" value={site.id} />

                    <label className="inline-field">
                      <span className="inline-field-label">{levels.level3}の名前</span>
                      <input
                        name="name"
                        defaultValue={site.name}
                        aria-label={`${site.name} の名前`}
                        style={{ width: 180 }}
                      />
                    </label>

                    <label className="inline-field">
                      <span className="inline-field-label">週のはじまり</span>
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
                    </label>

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
                    note={`この${levels.level3}で登録した過去の実績も削除します。元に戻せません。`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted">
        {parentTitle}は後から変更できません。別の{levels.level1}の{levels.level3}として扱いたい場合は、新しく追加してください。
        過去の実績は「どの{levels.level3}のどの{levels.level1}で取ったか」で記録されているためです。
      </p>
    </>
  )
}

/** 事業の削除（032）。その事業のマスタと過去の実績もすべて消える。 */
export function BusinessDelete({ id, name }: { id: string; name: string }) {
  const [state, action] = useActionState(deleteBusinessAction, IDLE)
  return (
    <>
      <Message state={state} />
      <DeleteForm
        action={action}
        idName="business_id"
        id={id}
        label={name}
        note="この事業のマスタ（すべての段）と、この事業で登録した過去の実績をすべて削除します。元に戻せません。最後の 1 つの事業は削除できません。"
      />
    </>
  )
}
