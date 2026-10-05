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

import { editCarrierAction, editSiteAction } from '@/modules/performance/actions'
import {
  PERFORMANCE_ITEM_LABELS,
  PERFORMANCE_ITEMS,
} from '@/modules/performance/domain/performance'
import type { Carrier, Site } from '@/modules/performance/repository'
import { IDLE } from '@/modules/shared/action-result'

function SaveButton({ label = '更新' }: { label?: string }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button secondary" disabled={pending}>
      {pending ? '保存中…' : label}
    </button>
  )
}

export function CarrierRows({ carriers }: { carriers: readonly Carrier[] }) {
  const [state, formAction] = useActionState(editCarrierAction, IDLE)

  if (carriers.length === 0) {
    return <p className="muted">まだキャリアを登録していません。上のフォームから追加してください。</p>
  }

  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>順</th>
              <th>コード</th>
              <th>表示名</th>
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
                  {PERFORMANCE_ITEMS.filter((item) => carrier.usage[item])
                    .map((item) => PERFORMANCE_ITEM_LABELS[item])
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
                      aria-label={`${carrier.code} の表示名`}
                      style={{ width: 120 }}
                    />
                    <input
                      name="sort_order"
                      type="number"
                      defaultValue={carrier.sortOrder}
                      aria-label={`${carrier.code} の表示順`}
                      style={{ width: 72 }}
                    />

                    {PERFORMANCE_ITEMS.map((item) => (
                      <label key={item} className="choice">
                        <input
                          type="checkbox"
                          name={`uses_${item}`}
                          value="on"
                          defaultChecked={carrier.usage[item]}
                        />
                        <span>{PERFORMANCE_ITEM_LABELS[item]}</span>
                      </label>
                    ))}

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

  const carrierName = (carrierId: string): string =>
    carriers.find((carrier) => carrier.id === carrierId)?.name ?? '（不明なキャリア）'

  if (sites.length === 0) {
    return <p className="muted">まだ現場を登録していません。上のフォームから追加してください。</p>
  }

  return (
    <>
      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>キャリア</th>
              <th>現場名</th>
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
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted">
        キャリアは後から変更できません。別のキャリアの現場として扱いたい場合は、新しく追加してください。
        過去の実績は「どの現場のどのキャリアで取ったか」で記録されているためです。
      </p>
    </>
  )
}
