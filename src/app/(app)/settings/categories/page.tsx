import { redirect } from 'next/navigation'

import { Field, Form, TextInput } from '@/components/form'
import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { createCategory, editCategory, setCategoryActive } from '@/modules/expenses/categories/actions'
import { listCategories } from '@/modules/expenses/categories/repository'

export const metadata = { title: '勘定科目 | Company OS' }

export default async function CategoriesPage() {
  const context = await requireMember()
  if (!can(context.role, 'master.manage')) redirect('/settings/no-permission')

  const categories = await listCategories(context.organizationId)

  return (
    <main>
      <h1>勘定科目</h1>

      <p className="muted">
        経費の申請時は、ここで定義した科目からの選択のみを許可します。
        自由入力を許すと集計が壊れるためです。
      </p>

      <section className="panel">
        <h2>科目を追加する</h2>
        <Form action={createCategory} submitLabel="追加する">
          <Field
            label="コード"
            name="code"
            required
            hint="英小文字・数字・アンダースコアのみ（例: travel）。後から変更できません。"
          >
            <TextInput name="code" required hint placeholder="travel" />
          </Field>

          <Field label="科目名" name="name" required>
            <TextInput name="name" required placeholder="旅費交通費" />
          </Field>

          <Field label="表示順" name="sort_order" hint="小さいほど上に表示されます。空欄なら末尾に追加します。">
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
                <th>順</th>
                <th>コード</th>
                <th>科目名</th>
                <th>状態</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((category) => (
                <tr key={category.id} className={category.isActive ? undefined : 'inactive'}>
                  <td>{category.sortOrder}</td>
                  <td><code>{category.code}</code></td>
                  <td>
                    {category.name}
                    {category.isUnknown && <span className="badge">要確認の受け皿</span>}
                  </td>
                  <td>
                    <span className="badge">{category.isActive ? '有効' : '無効'}</span>
                  </td>
                  <td>
                    <div className="row-actions">
                      <Form action={editCategory} submitLabel="更新">
                        <input type="hidden" name="category_id" value={category.id} />
                        <input
                          name="name"
                          defaultValue={category.name}
                          aria-label={`${category.code} の科目名`}
                        />
                        <input
                          name="sort_order"
                          type="number"
                          defaultValue={category.sortOrder}
                          aria-label={`${category.code} の表示順`}
                        />
                      </Form>

                      {!category.isUnknown && (
                        <Form
                          action={setCategoryActive}
                          submitLabel={category.isActive ? '無効にする' : '有効にする'}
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
              ))}
            </tbody>
          </table>
        </div>

        <p className="muted">
          科目は削除しません。過去の経費が参照しているためです。使わなくなった科目は「無効」にすると、
          新規申請の選択肢から外れます。
          「わからない」科目は、判断に迷う入力者の受け皿として必要なため無効にできません。
        </p>
      </section>
    </main>
  )
}
