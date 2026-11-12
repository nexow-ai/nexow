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

// WHY THIS EXISTS. 0159 revoked `sanitize_widget_icon` from anon and authenticated as
// a helper nothing reachable called. 0192 then called it from `sanitize_widget_artifact`,
// which is SECURITY INVOKER and is read by the invoker `community_feed`. Every feed page
// with a widget post failed for every viewer ("permission denied for function
// sanitize_widget_icon") until 0198 granted it back. An invoker function runs its
// callees as the caller, so a role that may call it must also be able to call them.
describe('migration hygiene: invoker functions only call what their callers may run', () => {
  const ROLES = ['anon', 'authenticated'] as const
  type Role = (typeof ROLES)[number]
  const defs = new Map<string, { invoker: boolean; body: string; file: string }>()
  const revoked = new Map<string, Set<Role>>()
  const stmt =
    /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(([\s\S]*?)\)\s*returns[\s\S]*?\bas\s+(\$\w*\$)([\s\S]*?)\3|(revoke|grant)\s+(?:all|execute)(?:\s+privileges)?\s+on\s+function\s+public\.(\w+)\s*\([^)]*\)\s+(?:from|to)\s+([^;]+);/gi

  // In file order, so the last definition and the last grant/revoke win.
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/--[^\n]*/g, '')
    for (const m of sql.matchAll(stmt)) {
      if (m[1]) {
        const header = m[0].slice(0, m[0].indexOf(m[3]!))
        defs.set(m[1], { invoker: !/security\s+definer/i.test(header), body: m[4]!, file })
        continue
      }
      const fn = m[6]!
      const set = revoked.get(fn) ?? new Set<Role>()
      for (const role of ROLES) {
        if (!new RegExp(`\\b(${role}|public)\\b`, 'i').test(m[7]!)) continue
        if (m[5]!.toLowerCase() === 'revoke') set.add(role)
        else set.delete(role)
      }
      revoked.set(fn, set)
    }
  }

  it('parses the functions and the revokes', () => {
    // A broken regex would leave both maps empty and the check below vacuous.
    expect(defs.size).toBeGreaterThan(100)
    expect(defs.get('sanitize_widget_artifact')?.invoker).toBe(true)
    expect(defs.get('widget_repo_tree')?.invoker).toBe(false)
    expect([...revoked.values()].filter((s) => s.size).length).toBeGreaterThan(20)
  })

  it('never calls a helper revoked from a role that may call the invoker', () => {
    const broken: string[] = []
    for (const [fn, def] of defs) {
      if (!def.invoker) continue
      const callerBlocked = revoked.get(fn) ?? new Set<Role>()
      for (const call of def.body.matchAll(/public\.(\w+)\s*\(/g)) {
        const callee = call[1]!
        if (!defs.has(callee)) continue
        for (const role of ROLES) {
          if (!callerBlocked.has(role) && revoked.get(callee)?.has(role)) {
            broken.push(`${def.file}: ${fn} → ${callee} (${role})`)
          }
        }
      }
    }
    expect([...new Set(broken)]).toEqual([])
  })
})
