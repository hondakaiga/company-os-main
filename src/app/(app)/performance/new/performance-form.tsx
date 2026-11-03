'use client'

/**
 * 実績の入力フォーム（スマホ前提）。
 *
 * 【「稼働なし」は 2 タップで終わる】
 *   土日・休業日も提出対象なので、休みの日は「稼働なし」を出す運用になる。
 *   画面を開いた時点で日付は当日が入っているため、
 *     ①「稼働なし」を押す → ②「登録する」を押す
 *   の 2 タップで完了する。ここが 3 タップ以上になると提出率が落ちて、
 *   提出状況の画面が機能しなくなる。
 *
 * 【1 日に複数の現場を登録できる】
 *   移植元のシステムは同日・同キャリアで複数現場があると
 *   現場・クライアントが最後のものだけ残り、内訳が失われていた。
 *   「＋ 実績を追加」で行を増やし、すべてを別の明細として保存する。
 *
 * 【キャリアを選ぶと現場が絞られる】
 *   現場はキャリアに紐づく（「現場A / docomo」と「現場A / KDDI」は別物）。
 *   DB の複合外部キーが矛盾を拒否するが、そもそも選べないようにする。
 */

import Link from 'next/link'
import { useActionState, useRef, useState } from 'react'
import { useFormStatus } from 'react-dom'

import { ChoiceGroup } from '@/components/choice-group'
import { ConfirmSubmit } from '@/components/confirm-submit'
import { deletePerformanceDayAction, savePerformanceDayAction } from '@/modules/performance/actions'
import {
  type ItemSettings,
  PERFORMANCE_ITEMS,
  type CarrierItemUsage,
  type PerformanceCounts,
  type PerformanceItem,
} from '@/modules/performance/domain/performance'
import { IDLE } from '@/modules/shared/action-result'

export interface CarrierChoice {
  id: string
  /** 属する事業（032） */
  businessId: string
  name: string
  usage: CarrierItemUsage
}

/** 事業ごとの段の呼び名と項目（032） */
export interface BusinessChoice {
  id: string
  name: string
  levels: { level1: string; level2: string | null; level3: string }
  itemSet: ItemSettings
}

export interface SiteChoice {
  id: string
  carrierId: string
  name: string
}

export interface ClientChoice {
  id: string
  name: string
}

/**
 * 画面上の件数。
 *
 * 【なぜ数値ではなく文字列で持つか】
 *   数値で持つと「空欄」を表せず、初期値として 0 を出すしかない。
 *   すると入力のたびに、先に入っている 0 を消してから数字を打つことになる。
 *   スマホで 6 項目 × 明細の数だけこれをやらせると、入力が苦痛になる。
 *   空欄のまま出し、空欄は 0 として登録する。
 *   サーバ側（actions.ts の readEntries）も空欄を 0 として読むので、
 *   画面を素通りして送られてきた場合でも同じ結果になる。
 */
type CountInputs = Record<PerformanceItem, string>

/** 画面上の 1 明細。id はキーのためだけに使う。 */
interface EntryRow {
  key: number
  /** 画面で選んでいる事業（送らない。キャリアから決まる） */
  businessId: string
  carrierId: string
  siteId: string
  clientId: string
  counts: CountInputs
}

const EMPTY_COUNTS: CountInputs = Object.fromEntries(PERFORMANCE_ITEMS.map((item) => [item, ''])) as CountInputs

/**
 * 保存済みの件数を画面の表示に直す。
 * 0 は空欄で見せる（修正のときも 0 を消す手間が出ないようにするため）。
 */
function toCountInputs(counts: PerformanceCounts): CountInputs {
  const result = { ...EMPTY_COUNTS }
  for (const item of PERFORMANCE_ITEMS) {
    if (counts[item] !== 0) result[item] = String(counts[item])
  }
  return result
}

/** 直近に使った組み合わせがあれば、それを初期値にする。 */
export interface RecentCombination {
  carrierId: string
  siteId: string
  clientId: string
}

function newRow(
  key: number,
  recent: RecentCombination | null,
  businessOf: (carrierId: string) => string,
): EntryRow {
  return {
    key,
    businessId: businessOf(recent?.carrierId ?? ''),
    carrierId: recent?.carrierId ?? '',
    siteId: recent?.siteId ?? '',
    clientId: recent?.clientId ?? '',
    counts: { ...EMPTY_COUNTS },
  }
}

export interface PerformanceFormProps {
  /** 事業ごとの段の呼び名と項目（032）。少なくとも 1 つ */
  businesses: readonly BusinessChoice[]
  carriers: readonly CarrierChoice[]
  sites: readonly SiteChoice[]
  clients: readonly ClientChoice[]
  /**
   * クライアント（発注元）を記録する会社か（会社設定 performance_client_enabled）。
   * false なら欄を出さず、取引先が未登録でも登録できる。
   */
  useClients: boolean
  /** 既定の使用日（当日、または編集中の日）。 */
  defaultDate: string
  /** 選べる最大の日付（JST の今日）。未来日を選ばせない。 */
  maxDate: string
  recent: RecentCombination | null
  /** 編集するときの既存の内容。 */
  existing?: {
    dayId: string
    worked: boolean
    note: string | null
    entries: Array<{
      carrierId: string
      siteId: string
      clientId: string
      counts: PerformanceCounts
    }>
  }
  /** 誰の実績として登録するか。 */
  memberId: string
  memberName: string
  /** 管理者が他の人の代理で入力しているか。 */
  onBehalf: boolean
  /**
   * 実績の下に出す交通費の欄（会社設定 performance_transport_input が on のときだけ渡す）。
   * 入れた金額は、登録した時点でその日の交通費（経費）として申請される。
   */
  transport?: TransportFieldProps
  /**
   * 本人がまだ出していない、出せる日（新しい日から。defaultDate を含んでよい）。
   * 登録後の「別の日を登録する」で次に開く日に使う。省略すると日付を空にして選ばせる。
   */
  openDates?: readonly string[]
}

export interface TransportFieldProps {
  /** 初期値（その日の分、無ければ前回の金額）。空なら空欄 */
  defaultAmount: string
  /** 初期値（その日の分、無ければ前回の区間） */
  defaultRoute: string
  /** その日の交通費がすでに申請済み以降なら、書き換えさせずに見せる */
  locked: { amount: number; route: string; statusLabel: string } | null
}

const YEN = new Intl.NumberFormat('ja-JP')

/**
 * 交通費の欄。実績の明細の下、登録ボタンの手前に置く（入力は 1 画面で終わらせる）。
 * 一覧・入れ忘れ・集計・承認は別の画面（経費 →「交通費」・月次集計・承認待ち）で行う。
 *
 * 【金額と区間を横に並べる】
 *   区間は金額とセットで必須。前回の金額・区間が初めから入るので、同じなら触らずに下へ進める。
 *
 * 【稼働なしの日は出さない】
 *   休みの日に交通費は発生しない。欄を出すと誤って登録される。
 */
function TransportField({ transport }: { transport: TransportFieldProps }) {
  if (transport.locked !== null) {
    return (
      <section className="panel transport-field is-locked">
        <h2>交通費</h2>
        <p className="transport-field-locked">
          <strong>{YEN.format(transport.locked.amount)} 円</strong>
          {transport.locked.route !== '' && <span>{transport.locked.route}</span>}
          <span className="badge">{transport.locked.statusLabel}</span>
        </p>
        <p className="hint">
          申請済みのため、ここでは変えられません。直すときは管理者に差し戻しを依頼してください。
        </p>
      </section>
    )
  }

  return (
    <section className="panel transport-field">
      <h2>交通費</h2>
      <div className="transport-field-row">
        <div className="field">
          <label htmlFor="transport_amount">金額（円・往復の合計）</label>
          <input
            id="transport_amount"
            name="transport_amount"
            type="text"
            inputMode="numeric"
            placeholder="例: 640"
            defaultValue={transport.defaultAmount}
          />
        </div>
        <div className="field">
          <label htmlFor="transport_route">
            区間<span className="required"> ※金額を入れたら必須</span>
          </label>
          <input
            id="transport_route"
            name="transport_route"
            type="text"
            placeholder="例: 新宿〜町田"
            defaultValue={transport.defaultRoute}
          />
        </div>
      </div>
      <p className="hint">
        {transport.defaultAmount === ''
          ? '入れると、登録した時点でこの日の交通費として申請されます。かからなかった日は空欄のままにしてください。'
          : '前回と同じ金額・区間を入れてあります。違うときだけ直してください。かからなかった日は金額を消してください。'}
      </p>
    </section>
  )
}

/**
 * 入力欄をまとめて作り直すための外枠。
 *
 * 【なぜ key で作り直すか】
 *   「別の日を登録する」で前の入力が残っていると、
 *   前の日の件数をそのまま次の日に登録してしまう事故が起きる。
 *   画面を読み直させる（location を書き換える）方法もあるが、
 *   通信をやり直すぶん遅く、スマホでは体感に響く。
 *   key を変えて作り直せば、入力も登録結果の表示も一度に初期化できる。
 */
export function PerformanceForm(props: PerformanceFormProps) {
  const [attempt, setAttempt] = useState(0)
  // この画面で登録し終えた日。「別の日を登録する」で同じ日を開かないため（2026-11-01）。
  // 以前は作り直しても日付が同じ（今日＝登録済み）のままで、登録すると必ず「登録済み」で止まっていた
  const [done, setDone] = useState<readonly string[]>([])
  const [date, setDate] = useState(props.defaultDate)

  const nextOpen = (used: readonly string[]): string | undefined =>
    (props.openDates ?? []).find((candidate) => !used.includes(candidate))

  return (
    <PerformanceFormBody
      key={attempt}
      {...props}
      defaultDate={date}
      // 本人は、出せる日が残っているときだけ。管理者（openDates を渡さない）はいつでも日付を選んで登録できる
      anotherDate={props.openDates === undefined ? '' : nextOpen([...done, date])}
      onStartAnother={(saved) => {
        const used = [...done, saved]
        setDone(used)
        setDate(props.openDates === undefined ? '' : (nextOpen(used) ?? ''))
        setAttempt((value) => value + 1)
      }}
    />
  )
}

function PerformanceFormBody({
  carriers,
  sites,
  clients,
  useClients,
  defaultDate,
  maxDate,
  recent,
  existing,
  memberId,
  memberName,
  onBehalf,
  transport,
  businesses,
  anotherDate,
  onStartAnother,
}: PerformanceFormProps & {
  /** 「別の日を登録する」で開く日。'' は日付を選ばせる。undefined はもう出せる日が無い */
  anotherDate: string | undefined
  /** 登録後に「別の日を登録する」を押したとき。登録した日を渡す */
  onStartAnother: (savedDate: string) => void
}) {
  // 登録した日（送信の中身から覚える）
  const savedDate = useRef('')
  const [state, formAction] = useActionState(async (previous: Parameters<typeof savePerformanceDayAction>[0], formData: FormData) => {
    savedDate.current = String(formData.get('work_date') ?? '')
    return savePerformanceDayAction(previous, formData)
  }, IDLE)

  const firstBusiness = businesses[0]?.id ?? ''
  const businessOf = (carrierId: string): string =>
    carriers.find((carrier) => carrier.id === carrierId)?.businessId ?? firstBusiness

  const [worked, setWorked] = useState<string>(
    existing === undefined ? '' : existing.worked ? 'true' : 'false',
  )

  const [rows, setRows] = useState<EntryRow[]>(() => {
    if (existing !== undefined && existing.entries.length > 0) {
      return existing.entries.map((entry, index) => ({
        key: index,
        businessId: businessOf(entry.carrierId),
        carrierId: entry.carrierId,
        siteId: entry.siteId,
        clientId: entry.clientId,
        counts: toCountInputs(entry.counts),
      }))
    }
    // 新規なら 1 行だけ開いておく（毎回「追加」を押させない）
    return [newRow(0, recent, businessOf)]
  })

  const [nextKey, setNextKey] = useState(rows.length)

  const updateRow = (key: number, patch: Partial<Omit<EntryRow, 'key'>>): void => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  /**
   * 件数を打ち替える。
   *
   * 空欄をそのまま空欄として保つ（0 を書き戻さない）ことがこの関数の要点。
   * 数字以外は捨て、先頭の 0 も落とす（「02」を残さない）。
   */
  const updateCount = (key: number, item: PerformanceItem, raw: string): void => {
    const digits = raw.replace(/[^0-9]/g, '').slice(0, 3)
    const value = digits === '' ? '' : String(Number(digits))

    setRows((current) =>
      current.map((row) =>
        row.key === key ? { ...row, counts: { ...row.counts, [item]: value } } : row,
      ),
    )
  }

  const addRow = (): void => {
    // 2 行目以降は、直前の行と同じキャリア・クライアントを引き継ぐ
    // （同じ日に同じクライアントの別現場へ行くことが多い）
    const last = rows[rows.length - 1]
    setRows((current) => [
      ...current,
      {
        key: nextKey,
        businessId: last?.businessId ?? firstBusiness,
        carrierId: last?.carrierId ?? '',
        siteId: '',
        clientId: last?.clientId ?? '',
        counts: { ...EMPTY_COUNTS },
      },
    ])
    setNextKey((value) => value + 1)
  }

  const removeRow = (key: number): void => {
    setRows((current) => (current.length <= 1 ? current : current.filter((row) => row.key !== key)))
  }

  const carrierOptionsFor = (businessId: string) =>
    carriers
      .filter((carrier) => carrier.businessId === businessId)
      .map((carrier) => ({ value: carrier.id, label: carrier.name }))
  const businessOptions = businesses.map((business) => ({ value: business.id, label: business.name }))

  const isEditing = existing !== undefined

  /**
   * 登録が終わったら、入力欄ではなく結果を出す。
   *
   * 【なぜフォームを残さないか】
   *   登録したのに入力した数字がそのまま画面に残っていると、
   *   「登録できていないのでは」と見え、もう一度押したくなる。
   *   （2 回目は 1 人 1 日 1 件の制約で弾かれるが、不安にさせる時点で失敗）
   *   修正のときは、いまの内容を直す画面なのでフォームを残す。
   */
  if (!isEditing && state.status === 'success') {
    return (
      <section className="panel">
        <p className="notice success" role="status" style={{ whiteSpace: 'pre-wrap' }}>
          {state.message}
        </p>
        <div className="button-row">
          {/* 代理で登録したときは、その人の実績へ戻す（管理者自身の一覧では続きが見えない） */}
          <Link href={onBehalf ? `/performance/members/${memberId}` : '/performance'} className="button">
            {onBehalf ? `${memberName} の実績へ` : '実績の一覧へ'}
          </Link>
          {anotherDate !== undefined && (
            <button type="button" className="button secondary" onClick={() => onStartAnother(savedDate.current)}>
              {anotherDate === ''
                ? '別の日を登録する'
                : `${Number(anotherDate.slice(5, 7))}/${Number(anotherDate.slice(8, 10))} の実績を登録する`}
            </button>
          )}
        </div>
      </section>
    )
  }

  return (
    <>
      {onBehalf && (
        <p className="notice" role="status">
          <strong>{memberName}</strong> の実績として登録します（代理入力）。
        </p>
      )}

      {state.status !== 'idle' && state.message !== undefined && (
        <p
          className={state.status === 'error' ? 'notice error' : 'notice success'}
          role="status"
          style={{ whiteSpace: 'pre-wrap' }}
        >
          {state.message}
        </p>
      )}

      {state.fieldErrors !== undefined && Object.keys(state.fieldErrors).length > 0 && (
        <ul className="notice error">
          {Object.entries(state.fieldErrors).map(([field, message]) => (
            <li key={field}>{message}</li>
          ))}
        </ul>
      )}

      <form data-action-status={state.status} action={formAction} className="stack">
        <input type="hidden" name="member_id" value={memberId} />
        {isEditing && <input type="hidden" name="day_id" value={existing.dayId} />}

        <section className="panel">
          <div className="field">
            <label htmlFor="work_date">
              使用日<span className="required"> ※必須</span>
            </label>
            <input
              id="work_date"
              name="work_date"
              type="date"
              defaultValue={defaultDate}
              max={maxDate}
              required
              // 編集では日付を変えられない（変えたいなら削除して登録し直す）
              readOnly={isEditing}
              aria-describedby="work_date-hint"
            />
            <p className="hint" id="work_date-hint">
              {isEditing
                ? '登録済みの実績の日付は変更できません。別の日にする場合は削除して登録し直してください。'
                : '今日の分を登録する場合はそのままで構いません。'}
            </p>
          </div>

          <fieldset className="field">
            <legend>
              稼働<span className="required"> ※必須</span>
            </legend>
            <ChoiceGroup
              name="worked"
              value={worked}
              onChange={setWorked}
              options={[
                { value: 'true', label: '稼働あり' },
                { value: 'false', label: '稼働なし' },
              ]}
            />
            <p className="hint">
              休みの日も「稼働なし」で出してください。出していない日は「未提出」として管理者に表示されます。
            </p>
          </fieldset>
        </section>

        {/* 稼働なしのときは明細の欄をすべて消す（2 タップで終わらせるため） */}
        {worked === 'true' && (
          <>
            {carriers.length === 0 || sites.length === 0 || (useClients && clients.length === 0) ? (
              <p className="notice error" role="alert">
                実績を登録するための準備ができていません。
                {carriers.length === 0 && ' 選択肢（マスタ）が未登録です。'}
                {carriers.length > 0 && sites.length === 0 && ' 最後の段の選択肢が未登録です。'}
                {useClients && clients.length === 0 && ' クライアント（取引先）が未登録です。'}
                管理者に登録を依頼してください。
              </p>
            ) : (
              <>
                {rows.map((row, index) => {
                  const business = businesses.find((item) => item.id === row.businessId) ?? businesses[0]
                  if (business === undefined) return null
                  const { levels, itemSet } = business
                  const parentTitle =
                    levels.level2 === null ? levels.level1 : `${levels.level1}（${levels.level2}）`
                  const carrier = carriers.find((item) => item.id === row.carrierId)
                  const availableSites = sites.filter((site) => site.carrierId === row.carrierId)
                  // 事業で使う項目のうち、選んだ行で扱う項目だけ（030・032）
                  const items = itemSet.visible.filter(
                    (item) => carrier === undefined || carrier.usage[item],
                  )

                  return (
                    <section className="panel" key={row.key}>
                      <div className="page-head">
                        <h2 style={{ fontSize: '1rem' }}>実績 {index + 1}</h2>
                        {rows.length > 1 && (
                          <button
                            type="button"
                            className="button secondary"
                            onClick={() => removeRow(row.key)}
                          >
                            この行を削除
                          </button>
                        )}
                      </div>

                      {businesses.length > 1 && (
                        <fieldset className="field">
                          <legend>
                            事業<span className="required"> ※必須</span>
                          </legend>
                          <ChoiceGroup
                            name={`entries.${index}.business`}
                            value={row.businessId}
                            // 事業を変えたら選び直す（選択肢は事業ごとに違うため）
                            onChange={(value) =>
                              updateRow(row.key, { businessId: value, carrierId: '', siteId: '' })
                            }
                            options={businessOptions}
                          />
                        </fieldset>
                      )}

                      <fieldset className="field">
                        <legend>
                          {parentTitle}<span className="required"> ※必須</span>
                        </legend>
                        <ChoiceGroup
                          name={`entries.${index}.carrier_id`}
                          value={row.carrierId}
                          // 上の段を変えたら下の段を選び直す（下の段は上の段に紐づくため）
                          onChange={(value) => updateRow(row.key, { carrierId: value, siteId: '' })}
                          options={carrierOptionsFor(business.id)}
                        />
                      </fieldset>

                      <div className="field">
                        <label htmlFor={`entries.${index}.site_id`}>
                          {levels.level3}<span className="required"> ※必須</span>
                        </label>
                        <select
                          id={`entries.${index}.site_id`}
                          name={`entries.${index}.site_id`}
                          value={row.siteId}
                          onChange={(event) => updateRow(row.key, { siteId: event.target.value })}
                          disabled={row.carrierId === ''}
                        >
                          <option value="">
                            {row.carrierId === ''
                              ? `先に${levels.level1}を選んでください`
                              : '選択してください'}
                          </option>
                          {availableSites.map((site) => (
                            <option key={site.id} value={site.id}>
                              {site.name}
                            </option>
                          ))}
                        </select>
                        {row.carrierId !== '' && availableSites.length === 0 && (
                          <p className="hint warning">
                            この{levels.level1}の{levels.level3}が登録されていません。管理者に登録を依頼してください。
                          </p>
                        )}
                      </div>

                      {/* クライアント（発注元）は記録する会社だけ（会社設定） */}
                      {useClients && (
                        <div className="field">
                          <label htmlFor={`entries.${index}.client_id`}>
                            クライアント<span className="required"> ※必須</span>
                          </label>
                          <select
                            id={`entries.${index}.client_id`}
                            name={`entries.${index}.client_id`}
                            value={row.clientId}
                            onChange={(event) =>
                              updateRow(row.key, {
                                clientId: event.target.value,
                              })
                            }
                          >
                            <option value="">選択してください</option>
                            {clients.map((client) => (
                              <option key={client.id} value={client.id}>
                                {client.name}
                              </option>
                            ))}
                          </select>
                          <p className="hint">一覧に無い場合は管理者に追加を依頼してください。</p>
                        </div>
                      )}

                      <div className="field">
                        <span className="muted">件数</span>
                        <div className="choice-group" style={{ alignItems: 'flex-end' }}>
                          {items.map((item) => (
                            <span key={item} style={{ display: 'inline-block', width: 96 }}>
                              <label
                                htmlFor={`entries.${index}.${item}`}
                                style={{
                                  display: 'block',
                                  fontSize: '0.82rem',
                                }}
                              >
                                {itemSet.labels[item]}
                              </label>
                              <input
                                id={`entries.${index}.${item}`}
                                name={`entries.${index}.${item}`}
                                type="number"
                                inputMode="numeric"
                                min={0}
                                max={999}
                                placeholder="0"
                                value={row.counts[item]}
                                onChange={(event) => updateCount(row.key, item, event.target.value)}
                              />
                            </span>
                          ))}
                        </div>
                        <p className="hint">空欄の項目は 0 件として登録します。</p>
                        {carrier !== undefined && items.length < itemSet.visible.length && (
                          <p className="hint">{carrier.name} で扱わない項目は表示していません。</p>
                        )}
                      </div>
                    </section>
                  )
                })}

                <div className="button-row">
                  <button type="button" className="button secondary" onClick={addRow}>
                    ＋ 実績を追加
                  </button>
                </div>
                <p className="muted">
                  同じ日に別の現場で稼働した場合は「実績を追加」で行を増やしてください。 稼働日数は
                  1 日のまま、現場ごとの内訳が残ります。
                </p>
              </>
            )}

            {/* 交通費は稼働ありの日だけ（休みの日に交通費は発生しない） */}
            {transport !== undefined && <TransportField transport={transport} />}
          </>
        )}

        <details className="more">
          <summary>備考を入力する</summary>
          <div className="stack" style={{ marginTop: 16 }}>
            <div className="field">
              <label htmlFor="note">備考</label>
              <textarea
                id="note"
                name="note"
                rows={3}
                defaultValue={existing?.note ?? ''}
                placeholder="稼働なしの理由など（任意）"
              />
            </div>
          </div>
        </details>

        <div className="button-row">
          <SubmitButton disabled={worked === ''} isEditing={isEditing} />
        </div>
      </form>

      {isEditing && (
        <DeleteForm dayId={existing.dayId} memberName={memberName} onBehalf={onBehalf} />
      )}
    </>
  )
}

function SubmitButton({ disabled, isEditing }: { disabled: boolean; isEditing: boolean }) {
  const { pending } = useFormStatus()

  return (
    <button type="submit" className="button" disabled={pending || disabled}>
      {pending ? '登録しています…' : isEditing ? '更新する' : '登録する'}
    </button>
  )
}

/**
 * 論理削除。
 *
 * 削除しても行は残り、同じ日をもう一度登録できる。
 * ただし数字が消えるので確認を出す（window.confirm は使わない）。
 */
function DeleteForm({
  dayId,
  memberName,
  onBehalf,
}: {
  dayId: string
  memberName: string
  onBehalf: boolean
}) {
  const [state, formAction] = useActionState(deletePerformanceDayAction, IDLE)

  return (
    <section className="panel">
      <h2 style={{ fontSize: '1rem' }}>この実績を削除する</h2>

      {state.status !== 'idle' && state.message !== undefined && (
        <p className={state.status === 'error' ? 'notice error' : 'notice success'} role="status">
          {state.message}
        </p>
      )}

      {/*
        削除が成功したときは、Server Action 側が実績の一覧へ戻す。
        消したあとの詳細画面は開けない（404 になる）ため、ここには残らない。
      */}
      <form data-action-status={state.status} action={formAction}>
        <input type="hidden" name="day_id" value={dayId} />
        <ConfirmSubmit
          label="削除する"
          confirmLabel="削除する"
          pendingLabel="削除しています…"
          confirmation={
            onBehalf
              ? `${memberName} のこの日の実績を削除します。\n集計からも外れます。同じ日をもう一度登録できます。`
              : 'この日の実績を削除します。\n集計からも外れます。同じ日をもう一度登録できます。'
          }
          danger
        />
      </form>
    </section>
  )
}
