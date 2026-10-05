'use client'

/**
 * 押せば決まる選択肢（ワンタップ）。
 *
 * 【なぜ select を使わないか】
 *   選択肢が 3〜6 個しかない項目で「開いて・選んで・閉じる」の 3 操作をさせない。
 *   スマホからの入力が多い画面では、この 1 項目あたり 2 操作の差が
 *   毎日の入力の面倒さに直結する。
 *
 * 【実体はラジオボタン】
 *   見た目はボタンだが中身は input[type=radio] なので、
 *   キーボード操作・読み上げ・フォーム送信がそのまま使える。
 *   見た目は globals.css の .choice-group / .choice が付ける
 *   （:has(input:checked) で選択中を反転させる）。
 *
 * 【タップ領域】
 *   .choice は min-height 44px を確保している。指で確実に当たる大きさ。
 */

export interface ChoiceOption {
  value: string
  label: string
}

export function ChoiceGroup({
  name,
  value,
  onChange,
  options,
  allowEmpty = false,
  clearLabel = '選択を外す',
}: {
  name: string
  value: string
  onChange: (value: string) => void
  options: readonly ChoiceOption[]
  /** 選ばない状態を許すか（任意の項目で使う）。 */
  allowEmpty?: boolean
  /** 選択を外すボタンの文言。 */
  clearLabel?: string
}) {
  return (
    <div className="choice-group">
      {options.map((option) => (
        <label key={option.value} className="choice">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
      {allowEmpty && value !== '' && (
        <button type="button" className="choice-clear" onClick={() => onChange('')}>
          {clearLabel}
        </button>
      )}
    </div>
  )
}
