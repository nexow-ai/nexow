#!/usr/bin/env bun
/**
 * Compare supabase/migrations/*.sql in the repo against
 * supabase_migrations.schema_migrations on the linked project.
 *
 * Exit 0 when the database has every repo migration (or is ahead).
 * Exit 1 when the database is behind — code that depends on a grant/table can
 * ship while the schema is still old (#197 §2).
 *
 * Needs SUPABASE_DB_URL or DATABASE_URL (Postgres connection string). The CI
 * job skips when neither secret is set.
 *
 * Supabase records the version as the numeric prefix only (`0170`), not the
 * full filename (`0170_phones`).
 */
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'

const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL
if (!url) {
  console.error('SUPABASE_DB_URL / DATABASE_URL is required')
  process.exit(2)
}

/** `0170_phones` → `0170`; already-numeric versions pass through. */
function versionKey(name: string): string {
  const m = name.match(/^(\d+)/)
  return m?.[1] ?? name
}

const migrationsDir = resolve(process.cwd(), 'supabase/migrations')
const files = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .map((f) => f.replace(/\.sql$/, ''))
  .sort()

if (files.length === 0) {
  console.error(`No migrations under ${migrationsDir}`)
  process.exit(2)
}

const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 })
try {
  await client.connect()
  const { rows } = await client.query<{ version: string }>(
    'select version from supabase_migrations.schema_migrations order by version'
  )
  const applied = new Set(rows.map((r) => versionKey(r.version)))
  const missing = files.filter((file) => !applied.has(versionKey(file)))

  console.log(`repo migrations: ${files.length}`)
  console.log(`applied on project: ${applied.size}`)
  if (missing.length) {
    console.error('Database is behind the repo. Unapplied migrations:')
    for (const file of missing) console.error(`  - ${file}`)
    console.error('Apply with `bun run db:push` (= `supabase db push --remote`) or the SQL editor.')
    process.exit(1)
  }
  console.log('OK: every repo migration is recorded on the project.')
} catch (err) {
  console.error('Failed to read supabase_migrations.schema_migrations:', err)
  process.exit(2)
} finally {
  await client.end().catch(() => {})
}
