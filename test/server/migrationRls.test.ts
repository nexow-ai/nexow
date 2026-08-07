// @vitest-environment node
//
// Every table in `public` must have row level security enabled. This is a static
// scan of supabase/migrations, not a database test — there is no live Postgres in
// CI, and the property is decidable from the SQL alone.
//
// WHY THIS EXISTS. Supabase's bootstrap runs
//   alter default privileges in schema public grant all on tables
//     to postgres, anon, authenticated, service_role
// so a `create table` in `public` carries full DML for `anon` — the key that ships
// inside the client bundle — the moment it exists, before any GRANT in the
// migration is read. RLS is the only thing that turns those privileges into
// something scoped. A table that forgets it is not "missing a policy", it is world
// writable through PostgREST, and nothing about the migration LOOKS wrong: the
// policies on the tables around it read exactly the same.
//
// That is what happened to `shared_themes` (0037), which ran without RLS from then
// until 0131. Its sibling `user_theme_installs` was rescued by accident, because
// 0101 enables RLS on everything in its guarded list on the way to attaching the
// aal2 policy. One of the two was caught by a migration that was not looking for
// it; the other was not caught at all. Hence a check that looks on purpose.

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(process.cwd(), 'supabase', 'migrations')

const sql = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((file) => ({ file, text: readFileSync(join(DIR, file), 'utf8') }))

const corpus = sql.map((s) => s.text).join('\n')

/** `create table [if not exists] [public.]name` — schema-qualified or bare (the
 *  migrations run with search_path = public). Tables in `private` are excluded:
 *  that schema is revoked from `public` wholesale, so RLS is not its boundary. */
function createdTables(text: string): string[] {
  const out: string[] = []
  const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:(public|private)\.)?([a-z0-9_]+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m[1]?.toLowerCase() === 'private') continue
    out.push(m[2]!.toLowerCase())
  }
  return out
}

/** Tables 0101 enables RLS on dynamically, inside `execute format(...)` over a
 *  `guarded text[]` literal — invisible to a plain `alter table` scan. Parsed from
 *  the migration rather than hardcoded so the list cannot drift out from under us. */
function dynamicallyEnabled(): Set<string> {
  const guardedBlock = corpus.match(/guarded\s+text\[\]\s*:=\s*array\[([\s\S]*?)\]\s*;/i)
  if (!guardedBlock) return new Set()
  return new Set(
    [...guardedBlock[1]!.matchAll(/'([a-z0-9_]+)'/gi)].map((m) => m[1]!.toLowerCase())
  )
}

const rlsEnabled = new Set<string>([
  ...[...corpus.matchAll(/alter\s+table\s+(?:public\.)?([a-z0-9_]+)\s+enable\s+row\s+level\s+security/gi)]
    .map((m) => m[1]!.toLowerCase()),
  ...dynamicallyEnabled()
])

describe('migration hygiene: row level security', () => {
  it('finds the migrations to scan', () => {
    // A silently-empty corpus would make every assertion below vacuously pass.
    expect(sql.length).toBeGreaterThan(100)
    expect(rlsEnabled.size).toBeGreaterThan(50)
  })

  it('enables RLS on every table created in the public schema', () => {
    const missing = sql.flatMap(({ file, text }) =>
      createdTables(text)
        .filter((t) => !rlsEnabled.has(t))
        .map((t) => `${t} (created in ${file})`)
    )
    // Named in the failure so a new offender is obvious without reading the regex.
    expect([...new Set(missing)]).toEqual([])
  })

  it('keeps shared_themes read-only rather than merely RLS-enabled', () => {
    // The regression that motivated 0131: RLS on, one permissive SELECT policy,
    // and no write policy — writes go through the security-definer RPC only.
    const m = sql.find((s) => s.file.startsWith('0131_'))
    expect(m, '0131_shared_themes_rls.sql is missing').toBeDefined()
    expect(m!.text).toMatch(/alter\s+table\s+public\.shared_themes\s+enable\s+row\s+level\s+security/i)
    expect(m!.text).toMatch(/on\s+public\.shared_themes\s+for\s+select/i)
    expect(m!.text).not.toMatch(/on\s+public\.shared_themes\s+for\s+(insert|update|delete|all)\b/i)
  })
})
