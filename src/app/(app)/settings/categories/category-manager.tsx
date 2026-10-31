/**
 * 経費の分類（勘定科目）の追加と一覧。データは呼び出し側が渡す（画面と説明書の画像で同じものを使う）。
 *
 * 【コードは出さない】（2026-10-23 利用者の指示）
 *   コードはシステムの中だけの背番号なので、利用者には科目名と表示順だけを見せる。
 */

import { Field, Form, TextInput } from '@/components/form'
import { createCategory, editCategory, setCategoryActive } from '@/modules/expenses/categories/actions'
import type { ExpenseCategory } from '@/modules/expenses/categories/repository'

export function CategoryManager({
  categories,
  transportCode,
}: {
  categories: readonly ExpenseCategory[]
  /** 交通費を入れる科目のコード（会社設定 transport_category_code） */
  transportCode: string
}) {
  return (
    <>
      <section className="panel">
        <h2>科目を追加する</h2>
        <Form action={createCategory} submitLabel="追加する">
          <Field label="科目名" name="name" required hint="社員が申請のときに選ぶ名前です（例: 旅費交通費）。同じ名前は登録できません。">
            <TextInput name="name" required hint placeholder="旅費交通費" />
          </Field>

          <Field label="表示順" name="sort_order" hint="小さい数ほど上に出ます。空欄なら一番下に足します。">
            <TextInput name="sort_order" type="number" hint />
          </Field>
        </Form>
      </section>

      <section className="panel">
        <h2>登録済みの科目（{categories.length} 件）</h2>

        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>科目名</th>
                <th>直す</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((category) => {
                const isTransport = category.code === transportCode
                return (
                  <tr key={category.id} className={category.isActive ? undefined : 'inactive'}>
                    <td>
                      <div>{category.name}</div>
                      {!category.isActive && <span className="badge">無効</span>}
                      {category.isUnknown && <span className="badge">要確認の受け皿</span>}
                      {isTransport && <span className="badge">交通費の入れ先</span>}
                    </td>
                    <td>
                      <div className="row-actions">
                        <Form action={editCategory} submitLabel="更新">
                          <input type="hidden" name="category_id" value={category.id} />
                          <label className="field">
                            <span className="hint">科目名</span>
                            <input name="name" defaultValue={category.name} />
                          </label>
                          <label className="field">
                            <span className="hint">表示順</span>
                            <input name="sort_order" type="number" defaultValue={category.sortOrder} />
                          </label>
                        </Form>

                        {!category.isUnknown && !(isTransport && category.isActive) && (
                          <Form
                            action={setCategoryActive}
                            submitLabel={category.isActive ? '無効にする' : '有効にする'}
                            secondary
                          >
                            <input type="hidden" name="category_id" value={category.id} />
                            <input
                              type="hidden"
                              name="activate"
                              value={category.isActive ? 'false' : 'true'}
                            />
                          </Form>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <p className="muted">
          科目は削除しません。過去の経費が使っているためです。使わなくなった科目は「無効にする」と、
          申請の選択肢から外れます（過去の経費はそのまま残ります）。
          「わからない」は判断に迷う社員の受け皿、「交通費の入れ先」は交通費が入る科目のため、無効にできません（名前は変えられます）。
        </p>
      </section>
    </>
  )
}
