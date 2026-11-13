// @vitest-environment node
//
// 0201: the community rate guard a client can't step around. A static scan of what
// the migration promises — client writes take the server's clock, every insert spends
// an attempt that a delete doesn't refund, the 0176 official exemption survives the
// rewrite — plus a drift check: the LAST migration to redefine the shared guard must
// still carry all of it (a later copy of 0043's body would silently reopen both holes).

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(process.cwd(), 'supabase', 'migrations')
const FILE = '0201_community_rate_guard_attempts.sql'
const sql = readFileSync(join(DIR, FILE), 'utf8')

function fnIn(source: string, name: string): string | null {
  const start = source.indexOf(`create or replace function ${name}(`)
  if (start < 0) return null
  return source.slice(start, source.indexOf('$$;', start))
}

function fn(name: string): string {
  const body = fnIn(sql, name)
  if (!body) throw new Error(`no ${name} in ${FILE}`)
  return body
}

/** The newest migration that defines `name`, and its body. */
function latestDefinition(name: string): { file: string, body: string } {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files.reverse()) {
    const body = fnIn(readFileSync(join(DIR, file), 'utf8'), name)
    if (body) return { file, body }
  }
  throw new Error(`${name} is defined nowhere`)
}

describe('0201 community rate guard', () => {
  const guard = fn('private.community_rate_guard')

  it('stays a security-definer trigger with an empty search_path', () => {
    expect(guard).toContain('security definer')
    expect(guard).toContain("set search_path = ''")
  })

  it('stamps created_at with the server clock for client roles only', () => {
    expect(guard).toMatch(/auth\.role\(\)[\s\S]*in \('authenticated', 'anon'\)/)
    expect(guard).toContain("jsonb_build_object('created_at', now())")
    // Server paths (service role, migrations) are not in the list.
    expect(guard).not.toMatch(/in \([^)]*service_role/)
  })

  it('counts attempts per minute and per hour in hit_rate_limit buckets', () => {
    expect(guard).toMatch(/hit_rate_limit\(v_bucket \|\| ':m', v_minute_max, 60000\)/)
    expect(guard).toMatch(/hit_rate_limit\(v_bucket \|\| ':h', v_hour_max, 3600000\)/)
    // Per table and per author, so one feature's cap can't spend another's.
    expect(guard).toContain("format('guard:%s.%s:%s', tg_table_schema, tg_table_name, v_uid)")
  })

  it('keeps the sliding row counts and the rate_limited error clients match on', () => {
    expect(guard).toContain("interval ''1 minute''")
    expect(guard).toContain("interval ''1 hour''")
    expect(guard.match(/raise exception 'rate_limited'/g)?.length).toBe(4)
  })

  it('keeps the 0176 official-account exemption, and stamps before it', () => {
    expect(guard).toContain('p.is_official')
    expect(guard.indexOf("'created_at', now()")).toBeLessThan(guard.indexOf('p.is_official'))
    // Exempt accounts never spend attempts.
    expect(guard.indexOf('p.is_official')).toBeLessThan(guard.indexOf('hit_rate_limit'))
  })

  it('pins created_at on UPDATE for client roles where edits are allowed', () => {
    const keep = fn('private.keep_created_at')
    expect(keep).toContain('security definer')
    expect(keep).toContain("set search_path = ''")
    expect(keep).toContain('new.created_at := old.created_at')
    expect(keep).toMatch(/auth\.role\(\)[\s\S]*in \('authenticated', 'anon'\)/)
    for (const table of ['profile_post_comments', 'chat_rooms', 'profile_posts']) {
      expect(sql).toMatch(new RegExp(
        `create trigger ${table}_keep_created_at\\s+before update of created_at on public\\.${table}\\s+for each row execute function private\\.keep_created_at\\(\\)`
      ))
    }
    expect(sql).toContain('revoke all on function private.keep_created_at() from public')
  })

  it('is still the guard every table runs (no later migration reverts it)', () => {
    const latest = latestDefinition('private.community_rate_guard')
    expect(latest.body, `${latest.file} redefines the guard`).toContain('hit_rate_limit')
    expect(latest.body, `${latest.file} redefines the guard`).toContain("'created_at', now()")
    expect(latest.body, `${latest.file} redefines the guard`).toContain('p.is_official')
  })
})
