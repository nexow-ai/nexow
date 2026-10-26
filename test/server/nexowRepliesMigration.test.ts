// @vitest-environment node
//
// 0176: @nexow replies. A static scan of the rules that make the queue safe — one job
// per mention, never for an official author (no loops), never on a blocked pair or a
// non-public post, caps at enqueue, an official flag nobody can grant themselves, a
// reserved handle, a reply written at most once, and the requester's credits paying
// under a kind the ledger accepts. The behaviour itself was run against a local
// Postgres 17 with stubs of the tables it touches when the migration was written
// (mention → 1 job, re-notify → still 1, nexow author → 0, blocked → 0, followers-only
// → skipped/not_public, 6th in the hour → rate_limited, two post_nexow_reply calls →
// 1 comment, reply to nexow without the handle → 0).

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(process.cwd(), 'supabase', 'migrations')
const file = readdirSync(DIR).find((f) => /^\d{4}_nexow_replies\.sql$/.test(f))
const sql = file ? readFileSync(join(DIR, file), 'utf8') : ''

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in ${file}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('nexow replies migration', () => {
  it('exists', () => {
    expect(file).toBeTruthy()
  })

  it('adds is_official readable by everyone and writable by nobody but trusted roles', () => {
    expect(sql).toMatch(/add column if not exists is_official boolean not null default false/)
    expect(sql).toMatch(/grant select \(is_official\) on table public\.profiles to anon, authenticated/)
    expect(sql).not.toMatch(/grant (insert|update)[^;]*is_official/i)
    const guard = fn('private.guard_profile_official')
    expect(guard).not.toContain('security definer') // current_user must be the caller
    expect(guard).toContain("current_user in ('postgres', 'service_role', 'supabase_admin')")
    expect(guard).toContain("'is_official_is_managed'")
    expect(guard).toContain("'username_reserved'")
    expect(sql).toMatch(/before insert or update on public\.profiles[\s\S]*guard_profile_official/)
  })

  it('reserves the nexow handle for the official row, sign-up hint included', () => {
    expect(fn('private.is_reserved_official_username')).toContain("'nexow'")
    expect(fn('public.username_available')).toContain('private.is_reserved_official_username(p_username)')
    expect(fn('private.nexow_profile_id')).toMatch(/lower\(p\.username\) = 'nexow' and p\.is_official/)
  })

  it('exempts official authors from the community rate guard', () => {
    const guard = fn('private.community_rate_guard')
    expect(guard).toMatch(/where p\.id = v_uid and p\.is_official\) then\s+return new;/)
    // still the 0043 guard for everyone else
    expect(guard).toContain("raise exception 'rate_limited'")
  })

  it('keeps one job per mention', () => {
    expect(sql).toMatch(/unique index if not exists nexow_replies_once_comment\s+on public\.nexow_replies \(source_comment_id\) where source_comment_id is not null/)
    expect(sql).toMatch(/unique index if not exists nexow_replies_once_post\s+on public\.nexow_replies \(post_id\) where source_comment_id is null/)
    expect(fn('private.enqueue_nexow_reply')).toContain('on conflict do nothing')
  })

  it('enqueues only for nexow, never for an official author, a blocked pair or a non-public post', () => {
    const body = fn('private.enqueue_nexow_reply')
    expect(body).toContain("new.type not in ('mention', 'reply', 'comment')")
    expect(body).toContain('new.recipient_id <> v_nexow')
    expect(body).toMatch(/p\.id = new\.actor_id and p\.is_official/)
    expect(body).toMatch(/new\.type in \('reply', 'comment'\) and not private\.mentions_nexow\(v_body\)/)
    expect(body).toContain('public.profile_blocks')
    expect(body).toMatch(/v_vis <> 'public'[\s\S]*'skipped'[\s\S]*'not_public'/)
    expect(sql).toMatch(/after insert on public\.profile_notifications\s+for each row execute procedure private\.enqueue_nexow_reply\(\)/)
  })

  it('caps at enqueue: 5 an hour, 20 a day per requester, 500 a day overall', () => {
    const caps = fn('private.nexow_reply_admission')
    expect(caps).toMatch(/interval '1 hour'[\s\S]*>= 5 then 'rate_limited'/)
    expect(caps).toMatch(/interval '1 day'[\s\S]*>= 20 then 'rate_limited'/)
    expect(caps).toMatch(/>= 500 then 'busy'/)
    // refusals that cost nothing do not count toward the next cap
    expect(fn('private.nexow_reply_counts')).not.toContain('rate_limited')
  })

  it('shows failures to the requester only, and lets no client write', () => {
    expect(sql).toMatch(/alter table public\.nexow_replies enable row level security/)
    expect(sql).toMatch(/requester_id = \(select auth\.uid\(\)\)\s+or status in \('queued', 'running', 'done'\)/)
    expect(sql).toMatch(/public\.can_view_post\(\(select auth\.uid\(\)\), p\.profile_id, p\.visibility\)/)
    expect(sql).not.toMatch(/on public\.nexow_replies for (insert|update|delete|all)/)
    expect(sql).toMatch(/tablename = 'nexow_replies'/)
  })

  it('writes a reply at most once per job, as nexow, through the service role only', () => {
    const post = fn('public.post_nexow_reply')
    expect(post).toContain('security definer')
    expect(post).toContain('for update')
    expect(post).toMatch(/if v_job\.reply_comment_id is not null then\s+return v_job\.reply_comment_id;/)
    expect(post).toContain('left(btrim(coalesce(p_body')
    expect(post).toContain('v_job.source_comment_id')
    expect(sql).toMatch(/revoke all on function public\.post_nexow_reply\([^)]*\) from authenticated/)
    expect(sql).toMatch(/grant execute on function public\.post_nexow_reply\([^)]*\) to service_role/)
  })

  it('retries only for the requester, twice, and never a refusal that would refuse again', () => {
    const retry = fn('public.retry_nexow_reply')
    expect(retry).toContain('requester_id = v_uid')
    expect(retry).toContain('manual_retries < 2')
    expect(retry).toContain("error_code in ('timeout', 'unavailable', 'busy', 'insufficient_credits')")
  })

  it("keeps every ai_usage_events kind and adds 'nexow'", () => {
    const kinds = sql.match(/ai_usage_events_kind_check\s+check \(kind in \(([^)]*)\)\)/)?.[1] ?? ''
    for (const kind of ['widget', 'link', 'title', 'bot', 'agent', 'copilot', 'widget-app', 'phone', 'vm', 'nexow']) {
      expect(kinds).toContain(`'${kind}'`)
    }
  })
})
