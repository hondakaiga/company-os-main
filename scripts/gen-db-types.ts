#!/usr/bin/env tsx
/**
 * DB スキーマから TypeScript の型を生成する。
 *
 *   DATABASE_URL=postgres://... npm run db:types
 *
 * 【supabase CLI ではなく自前で生成する理由】
 *   supabase CLI を入れなくても、DATABASE_URL さえあれば生成できるようにするため。
 *   顧客が自力で運用できることを優先している（要件 14）。
 *
 * 生成先: src/lib/supabase/database.types.ts
 * このファイルは手で編集しない。スキーマを変えたら再生成する。
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import postgres from 'postgres'

const OUTPUT = resolve(process.cwd(), 'src/lib/supabase/database.types.ts')

/** PostgreSQL の型 → TypeScript の型。 */
function tsType(dataType: string, udtName: string): string {
  switch (dataType) {
    case 'uuid':
    case 'text':
    case 'character varying':
    case 'character':
    case 'date':
    case 'timestamp with time zone':
    case 'timestamp without time zone':
    case 'time without time zone':
    case 'inet':
      return 'string'

    // bigint は円単位の整数。安全整数の範囲に収まるため number で扱う（ADR 0006）。
    case 'bigint':
    case 'integer':
    case 'smallint':
    case 'numeric':
    case 'real':
    case 'double precision':
      return 'number'

    case 'boolean':
      return 'boolean'

    case 'json':
    case 'jsonb':
      return 'Json'

    case 'ARRAY':
      return `${tsType(arrayElementType(udtName), udtName)}[]`

    case 'USER-DEFINED':
      // 列挙型。値は Enums から参照する。
      return `Database['app']['Enums']['${udtName}']`

    default:
      return 'unknown'
  }
}

function arrayElementType(udtName: string): string {
  // udt_name は配列だと先頭に _ が付く（_text など）
  const base = udtName.replace(/^_/, '')
  switch (base) {
    case 'text':
    case 'varchar':
    case 'uuid':
      return 'text'
    case 'int4':
    case 'int8':
    case 'numeric':
      return 'integer'
    case 'bool':
      return 'boolean'
    default:
      return 'text'
  }
}

interface ColumnRow {
  table_name: string
  column_name: string
  data_type: string
  udt_name: string
  is_nullable: 'YES' | 'NO'
  has_default: boolean
  is_generated: boolean
  kind: 'table' | 'view'
}

interface EnumRow {
  enum_name: string
  enum_value: string
}

interface FunctionRow {
  function_name: string
  arg_names: string[] | null
  arg_types: string[] | null
}

async function main(): Promise<void> {
  const DATABASE_URL = process.env.DATABASE_URL
  if (!DATABASE_URL) {
    console.error('DATABASE_URL が設定されていません。')
    process.exit(2)
  }

  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })

  try {
    const columns = await sql<ColumnRow[]>`
      select
        c.relname                                            as table_name,
        a.attname                                            as column_name,
        format_type(a.atttypid, null)                        as data_type_raw,
        t.typname                                            as udt_name,
        case when a.attnotnull then 'NO' else 'YES' end      as is_nullable,
        (d.adbin is not null)                                as has_default,
        (a.attidentity <> '' or a.attgenerated <> '')        as is_generated,
        case c.relkind when 'r' then 'table' else 'view' end as kind,
        case
          when t.typtype = 'e'                    then 'USER-DEFINED'
          when t.typcategory = 'A'                then 'ARRAY'
          else format_type(a.atttypid, null)
        end                                                  as data_type
      from pg_attribute a
      join pg_class c      on c.oid = a.attrelid
      join pg_namespace n  on n.oid = c.relnamespace
      join pg_type t       on t.oid = a.atttypid
      left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
      where n.nspname = 'public'
        and c.relkind in ('r', 'v')
        and a.attnum > 0
        and not a.attisdropped
      order by c.relname, a.attnum
    `

    const enums = await sql<EnumRow[]>`
      select t.typname as enum_name, e.enumlabel as enum_value
        from pg_type t
        join pg_enum e on e.enumtypid = t.oid
        join pg_namespace n on n.oid = t.typnamespace
       where n.nspname = 'app'
       order by t.typname, e.enumsortorder
    `

    // public スキーマの関数（Supabase の RPC から呼べるもの）
    const functions = await sql<FunctionRow[]>`
      select
        p.proname as function_name,
        p.proargnames as arg_names,
        array(
          select format_type(t, null)
            from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) as t
        ) as arg_types
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prokind = 'f'
       -- 拡張機能が作った関数は除く
       and not exists (
         select 1 from pg_depend d
          where d.objid = p.oid and d.deptype = 'e'
       )
     order by p.proname
    `

    if (columns.length === 0) {
      console.error('public スキーマにテーブルが見つかりません。migration を適用してください。')
      process.exit(1)
    }

    const enumsByName = new Map<string, string[]>()
    for (const row of enums) {
      const values = enumsByName.get(row.enum_name) ?? []
      values.push(row.enum_value)
      enumsByName.set(row.enum_name, values)
    }

    const byTable = new Map<string, ColumnRow[]>()
    for (const column of columns) {
      const list = byTable.get(column.table_name) ?? []
      list.push(column)
      byTable.set(column.table_name, list)
    }

    const tables = [...byTable.entries()].filter(([, cols]) => cols[0]?.kind === 'table')
    const views = [...byTable.entries()].filter(([, cols]) => cols[0]?.kind === 'view')

    const lines: string[] = []
    lines.push('/**')
    lines.push(' * このファイルは自動生成されます。手で編集しないでください。')
    lines.push(' *')
    lines.push(' *   DATABASE_URL=postgres://... npm run db:types')
    lines.push(' *')
    lines.push(' * スキーマ（supabase/migrations）を変更したら再生成してください。')
    lines.push(' */')
    lines.push('')
    lines.push('export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]')
    lines.push('')
    lines.push('export interface Database {')
    lines.push('  public: {')

    lines.push('    Tables: {')
    for (const [name, cols] of tables) {
      lines.push(`      ${name}: {`)
      lines.push('        Row: {')
      for (const c of cols) {
        lines.push(`          ${c.column_name}: ${tsType(c.data_type, c.udt_name)}${c.is_nullable === 'YES' ? ' | null' : ''}`)
      }
      lines.push('        }')

      lines.push('        Insert: {')
      for (const c of cols) {
        // 既定値がある列・生成列・NULL 許容列は省略できる
        const optional = c.has_default || c.is_generated || c.is_nullable === 'YES'
        lines.push(
          `          ${c.column_name}${optional ? '?' : ''}: ${tsType(c.data_type, c.udt_name)}${c.is_nullable === 'YES' ? ' | null' : ''}`,
        )
      }
      lines.push('        }')

      lines.push('        Update: {')
      for (const c of cols) {
        lines.push(`          ${c.column_name}?: ${tsType(c.data_type, c.udt_name)}${c.is_nullable === 'YES' ? ' | null' : ''}`)
      }
      lines.push('        }')
      lines.push('        Relationships: []')
      lines.push('      }')
    }
    lines.push('    }')

    lines.push('    Views: {')
    for (const [name, cols] of views) {
      lines.push(`      ${name}: {`)
      lines.push('        Row: {')
      for (const c of cols) {
        // ビューの列は基本的に NULL になりうる
        lines.push(`          ${c.column_name}: ${tsType(c.data_type, c.udt_name)} | null`)
      }
      lines.push('        }')
      lines.push('        Relationships: []')
      lines.push('      }')
    }
    lines.push('    }')

    lines.push('    Functions: {')
    for (const fn of functions) {
      lines.push(`      ${fn.function_name}: {`)
      lines.push('        Args: {')
      const names = fn.arg_names ?? []
      const types = fn.arg_types ?? []
      for (const [index, name] of names.entries()) {
        const pgType = types[index] ?? 'text'
        const isEnum = pgType.startsWith('app.')
        const tsArgType = isEnum
          ? `Database['app']['Enums']['${pgType.slice('app.'.length)}']`
          : tsType(pgType, pgType)
        lines.push(`          ${name}?: ${tsArgType} | null`)
      }
      lines.push('        }')
      lines.push('        Returns: Json')
      lines.push('      }')
    }
    lines.push('    }')
    lines.push('    Enums: Record<string, never>')
    lines.push('    CompositeTypes: Record<string, never>')
    lines.push('  }')

    lines.push('  app: {')
    lines.push('    Tables: Record<string, never>')
    lines.push('    Views: Record<string, never>')
    lines.push('    Functions: Record<string, never>')
    lines.push('    Enums: {')
    for (const [name, values] of enumsByName) {
      lines.push(`      ${name}: ${values.map((v) => `'${v}'`).join(' | ')}`)
    }
    lines.push('    }')
    lines.push('    CompositeTypes: Record<string, never>')
    lines.push('  }')
    lines.push('}')
    lines.push('')

    writeFileSync(OUTPUT, lines.join('\n'), 'utf-8')

    console.log(`型を生成しました: ${OUTPUT}`)
    console.log(`  テーブル : ${tables.length}`)
    console.log(`  ビュー   : ${views.length}`)
    console.log(`  関数     : ${functions.length}`)
    console.log(`  列挙型   : ${enumsByName.size}`)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

main().catch((error: unknown) => {
  console.error('型の生成に失敗しました:', error)
  process.exit(1)
})
