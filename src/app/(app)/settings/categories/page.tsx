import { redirect } from 'next/navigation'

import { requireMember } from '@/modules/auth/context'
import { can } from '@/modules/auth/domain/roles'
import { listCategories } from '@/modules/expenses/categories/repository'

import { CategoryManager } from './category-manager'

export const metadata = { title: '勘定科目 | Company OS' }

export default async function CategoriesPage() {
  const context = await requireMember()
  if (!can(context.role, 'master.manage')) redirect('/settings/no-permission')

  const categories = await listCategories(context.organizationId)

  return (
    <main>
      <h1>勘定科目</h1>

      <p className="muted">
        社員は経費を申請するとき、ここに登録した科目から選びます（自由に書く欄はありません。
        書き方が人によって違うと集計できないためです）。
      </p>

      <CategoryManager
        categories={categories}
        transportCode={context.settings.transport_category_code}
      />
    </main>
  )
}
