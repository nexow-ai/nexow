// @vitest-environment node
//
// 0192–0194: widget commit identity and the widget registry. CI runs no Postgres, so this
// is a static scan of the rules that keep the registry safe to expose (they were exercised
// against a real postgres:16 when written). The behaviour they protect:
//   - nothing is reachable except through SECURITY DEFINER functions with an empty
//     search_path, and the server-only ones are granted to service_role alone;
//   - code and chat tables are not readable by anyone directly;
//   - history is append-only, and a release's commit is frozen with the release;
//   - the release ingest can never fail a publish;
//   - 0192 restored the marketplace stamps 0110 dropped, and lets the commit fields through.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = join(process.cwd(), 'supabase', 'migrations')
const m0192 = readFileSync(join(dir, '0192_widget_commit_identity.sql'), 'utf8')
const m0193 = readFileSync(join(dir, '0193_widget_repos.sql'), 'utf8')
const m0194 = readFileSync(join(dir, '0194_widget_repos_backfill.sql'), 'utf8')
const m0195 = readFileSync(join(dir, '0195_widget_repo_late_bodies.sql'), 'utf8')

/** Every `create or replace function` block: its name and its body up to the closing $$;. */
function functions(sql: string): Array<{ name: string; body: string }> {
  const out: Array<{ name: string; body: string }> = []
  const re = /create or replace function ([a-z_.]+)\(/g
  let match: RegExpExecArray | null
  while ((match = re.exec(sql))) {
    const start = match.index
    const open = sql.indexOf('$$', start)
    const close = sql.indexOf('$$;', open + 2)
    out.push({ name: match[1]!, body: sql.slice(start, close + 3) })
  }
  return out
}

describe('0192 widget commit identity', () => {
  const artifact = functions(m0192).find((f) => f.name === 'public.sanitize_widget_artifact')!.body

  it('restores the marketplace stamps and carries the icon', () => {
    expect(artifact).toContain('public.widget_artifact_market_stamps(p_artifact)')
    expect(artifact).toContain("public.sanitize_widget_icon(p_artifact -> 'icon')")
  })

  it('lets the commit fields through every whitelist, validated', () => {
    const provenance = functions(m0192).find((f) => f.name === 'public.sanitize_widget_provenance')!.body
    for (const key of ["'commitId'", "'parentCommitId'", "'lineageId'", "'n'"]) expect(provenance).toContain(key)
    const history = functions(m0192).find((f) => f.name === 'public.sanitize_widget_history')!.body
    for (const key of ["'id'", "'parentId'", "'lineageId'", "'thumb'"]) expect(history).toContain(key)
    const chat = functions(m0192).find((f) => f.name === 'public.sanitize_widget_chat')!.body
    expect(chat).toContain("'commitId'")
    expect(functions(m0192).find((f) => f.name === 'public.widget_commit_id')!.body).toContain("'^[a-z0-9-]{8,96}$'")
  })

  it('creates no table and grants nothing', () => {
    // Statements, not prose (its header says "no grant").
    expect(m0192).not.toMatch(/^\s*create table/im)
    expect(m0192).not.toMatch(/^\s*grant\s/im)
  })
})

describe('0193 widget registry', () => {
  const tables = ['widget_repos', 'widget_commits', 'widget_commit_bodies', 'widget_repo_chat']

  it('enables RLS and revokes direct access on every table', () => {
    for (const table of tables) {
      expect(m0193).toContain(`alter table public.${table} enable row level security;`)
      expect(m0193).toContain(`revoke all on public.${table} from anon, authenticated;`)
      expect(m0193).not.toMatch(new RegExp(`grant [a-z, ]+ on public\\.${table} to (anon|authenticated)`))
    }
  })

  it('pins an empty search_path on every SECURITY DEFINER function', () => {
    const definers = functions(m0193).filter((f) => /security definer/i.test(f.body))
    expect(definers.length).toBeGreaterThan(10)
    for (const f of definers) expect(f.body, f.name).toMatch(/set search_path = ''/)
  })

  it('grants the server-only functions to service_role alone', () => {
    expect(m0193).toContain('grant execute on function public.widget_repo_push_as(uuid, text, jsonb) to service_role;')
    expect(m0193).not.toMatch(/widget_repo_push_as\([^)]*\) to [a-z, ]*(anon|authenticated)/)
    expect(m0193).toContain('grant execute on function public.widget_repos_forget_user(uuid) to service_role;')
    expect(m0193).not.toMatch(/widget_repos_forget_user\([^)]*\) to [a-z, ]*(anon|authenticated)/)
  })

  it('stamps the author from the session, never from the payload', () => {
    const push = functions(m0193).find((f) => f.name === 'private.widget_repo_push_core')!.body
    expect(push).toContain("v_entry ->> 'authorId' <> p_user::text")
    expect(push).toMatch(/p_user, v_username,/)
  })

  it('keeps history append-only and freezes a release\'s commit', () => {
    expect(m0193).toMatch(/create trigger widget_commits_freeze\s+before update on public\.widget_commits/)
    expect(m0193).toMatch(/create trigger widget_commit_bodies_freeze\s+before update on public\.widget_commit_bodies/)
    const freeze = functions(m0193).find((f) => f.name === 'public.marketplace_assets_freeze')!.body
    expect(freeze).toContain('new.commit_id is distinct from old.commit_id')
    // Every column 0137 froze is still frozen.
    for (const column of ['payload', 'royalty_bps', 'lineage_id', 'forked_from_lineage_id', 'author_id', 'parent_id']) {
      expect(freeze).toContain(`new.${column} is distinct from old.${column}`)
    }
  })

  it('checks every body against its own repo, with a strict boolean', () => {
    const readable = functions(m0193).find((f) => f.name === 'private.widget_repo_readable')!.body
    expect(readable).toContain('coalesce(')
    expect(readable).toContain('public.marketplace_has_asset_access(a.id)')
    const checkout = functions(m0193).find((f) => f.name === 'public.widget_repo_checkout')!.body
    expect(checkout).toContain('continue when not private.widget_repo_readable(r.repo);')
    expect(checkout).not.toMatch(/create temporary table/i)
  })

  it('never lets the release ingest fail a publish', () => {
    const trigger = functions(m0193).find((f) => f.name === 'public.marketplace_assets_widget_repo_ingest')!.body
    expect(trigger).toMatch(/exception when others then/)
    expect(m0193).toMatch(/create trigger marketplace_assets_widget_repo_ingest\s+after insert on public\.marketplace_assets/)
  })

  it('orders the commit lift between the sanitizer and the lineage triggers', () => {
    // BEFORE triggers fire alphabetically: 00_sanitize < 10_commit < lift_lineage < verify_lineage.
    expect(m0193).toMatch(/create trigger marketplace_assets_10_commit\s+before insert on public\.marketplace_assets/)
    expect('marketplace_assets_00_sanitize' < 'marketplace_assets_10_commit').toBe(true)
    expect('marketplace_assets_10_commit' < 'marketplace_assets_lift_lineage').toBe(true)
  })

  it('grants the commit column to readers explicitly (0137 is a column whitelist)', () => {
    expect(m0193).toContain('grant select (commit_id) on public.marketplace_assets to anon, authenticated;')
  })
})

describe('0194 backfill', () => {
  it('ingests oldest first, one exception block per listing', () => {
    expect(m0194).toContain('order by a.published_at asc, a.id asc')
    expect(m0194).toMatch(/perform private\.widget_repo_ingest_asset\(v_id\);[\s\S]*exception when others then/)
  })
})

describe('0195 late bodies', () => {
  const push = functions(m0195).find((f) => f.name === 'private.widget_repo_push_core')!.body

  it('lets only the commit\'s author attach code, once, while the repo publishes code', () => {
    expect(push).toContain("v_repo.visibility in ('source', 'public')")
    expect(push).toContain('c.author_id = p_user')
    expect(push).toMatch(/not exists \(\s*select 1 from public\.widget_commit_bodies b/)
    expect(push).toMatch(/set search_path = ''/)
  })

  it('still refuses to file a commit under someone else\'s name', () => {
    expect(push).toContain("v_entry ->> 'authorId' <> p_user::text")
  })

  it('keeps the function private', () => {
    expect(m0195).toContain('revoke all on function private.widget_repo_push_core(uuid, text, jsonb) from public;')
  })
})
