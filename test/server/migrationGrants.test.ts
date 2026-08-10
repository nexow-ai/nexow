// @vitest-environment node
//
// A static scan pairing the browser's write shapes against the GRANTs in
// supabase/migrations. Sibling of migrationRls.test.ts: RLS decides which rows a
// role may touch, privileges decide whether it may touch the table at all, and a
// table has to pass both.
//
// WHY THIS EXISTS. 0138 narrowed `profiles` from a table-level UPDATE grant to a
// per-column whitelist and held `id` back, on the reading that nobody should repoint
// a row. But `updateProfile` is an UPSERT, and PostgREST compiles one into
// `on conflict (id) do update set id = excluded.id, …` — the conflict target lands in
// the SET list, so a no-op assignment to `id` needs UPDATE on `id`, and without it
// every profile edit fails at once with `42501 permission denied for table profiles`.
// Fixed in 0141.
//
// The check is written as an implication rather than a flat "0141 exists": it reads
// the upsert out of the client, so dropping the upsert and dropping the grant stays
// green while dropping only the grant does not.

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations')

const corpus = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
  .join('\n')

const useAuth = readFileSync(join(process.cwd(), 'app', 'composables', 'account', 'useAuth.ts'), 'utf8')

/** `grant update (col) on table public.<table> to …authenticated`, allowing the
 *  spacing and the multi-role list the migrations actually use. */
function grantsUpdateColumn(table: string, column: string): boolean {
  const re = new RegExp(
    `grant\\s+update\\s*\\(\\s*${column}\\s*\\)\\s+on\\s+(?:table\\s+)?(?:public\\.)?${table}\\s+to\\s+[^;]*\\bauthenticated\\b`,
    'i'
  )
  return re.test(corpus)
}

describe('migration hygiene: column grants vs the client write shape', () => {
  it('finds both sides of the scan', () => {
    // A silently-empty corpus, or a moved composable, would make the assertion
    // below vacuously pass.
    expect(corpus.length).toBeGreaterThan(10_000)
    expect(corpus).toMatch(/grant\s+select\s*\(/i)
    expect(useAuth).toMatch(/from\('profiles'\)/)
  })

  it('grants UPDATE on the conflict column the profile upsert writes', () => {
    // `.upsert(patch, { onConflict: 'id' })` — the target of the check.
    const conflict = useAuth.match(/\.upsert\([^)]*onConflict:\s*'([a-z0-9_]+)'/i)?.[1]
    if (!conflict) return // no upsert left in the client: nothing to require.
    expect(
      grantsUpdateColumn('profiles', conflict),
      `useAuth upserts profiles on '${conflict}', so authenticated needs grant update (${conflict}) — see 0141`
    ).toBe(true)
  })

  it('keeps the marketplace identity columns out of every grant', () => {
    // The half of 0138 that must survive 0141: private for read and for write.
    for (const col of [
      'payout_wallet',
      'marketplace_terms_version',
      'marketplace_terms_wallet',
      'marketplace_terms_signature',
      'marketplace_terms_signed_at'
    ]) {
      expect(grantsUpdateColumn('profiles', col), `${col} must stay ungranted (0138)`).toBe(false)
      const select = new RegExp(
        `grant\\s+select\\s*\\(\\s*${col}\\s*\\)\\s+on\\s+(?:table\\s+)?(?:public\\.)?profiles`,
        'i'
      )
      expect(select.test(corpus), `${col} must stay unreadable (0138)`).toBe(false)
    }
  })
})
