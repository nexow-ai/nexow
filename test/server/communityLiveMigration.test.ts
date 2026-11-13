// @vitest-environment node
//
// 0197: community live. A static scan of the promises the migration makes: the only
// sender on `community:live` is a security-definer emitter that can never fail the
// write that fired it, sends only about public posts, carries ids and counts (the
// body only on `edit`), stays silent on cascades, and no client may send on the
// topic. Plus the counter hardening and the exact community_feed signature.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0197_community_live.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

/** Every `create policy … ;` statement on realtime.messages. */
function realtimePolicies(): string[] {
  return [...sql.matchAll(/create policy[\s\S]*?;/gi)]
    .map((m) => m[0])
    .filter((p) => /on\s+realtime\.messages/i.test(p))
}

const LIVE_CALLERS = [
  'private.community_live_on_like',
  'private.community_live_on_reaction',
  'private.community_live_on_comment',
  'private.community_live_on_post',
  'private.community_live_on_media'
]

describe('0197 community live', () => {
  it('emits from a security-definer function that never raises', () => {
    const emit = fn('private.community_live_emit')
    expect(emit).toContain('security definer')
    expect(emit).toContain("set search_path = ''")
    expect(emit).toMatch(/exception when others then\s+return;/)
    expect(emit).toContain("realtime.send(v_payload, 'activity', 'community:live', true)")
    expect(sql).toContain('revoke all on function private.community_live_emit(text, uuid, uuid, jsonb) from public;')
  })

  it('checks the switch, the post, then both budgets, before it sends', () => {
    const emit = fn('private.community_live_emit')
    const order = [
      'from private.community_live_settings',
      "v_post.visibility is distinct from 'public'",
      'private.community_live_actor_budget',
      'v_sent >= v_cfg.actor_per_10s',
      "public.hit_rate_limit(\n        'clive:g:'",
      'realtime.send('
    ].map((needle) => {
      const at = emit.indexOf(needle)
      expect(at, needle).toBeGreaterThan(-1)
      return at
    })
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    // Repeated toggles on the same post within 3 s are dropped.
    expect(emit).toContain('v_now_ms - 3000')
    expect(emit).toContain('if v_recent ? v_key then')
  })

  it('names the live triggers to sort last and reads the counters at commit', () => {
    // Row-level: deferred constraint triggers, so `n` is read after every counter
    // trigger of the transaction (cascaded rows included).
    for (const [trigger, table] of [
      ['profile_post_likes_zz_live', 'profile_post_likes'],
      ['profile_post_reactions_zz_live', 'profile_post_reactions'],
      ['profile_post_comments_zz_live', 'profile_post_comments']
    ] as const) {
      expect(sql).toContain(
        `create constraint trigger ${trigger}\n  after insert or delete on public.${table}\n  deferrable initially deferred\n  for each row`
      )
    }
    expect(sql).toContain(
      'create constraint trigger profile_posts_zz_live\n  after insert or update of body on public.profile_posts\n  deferrable initially deferred\n  for each row'
    )
    // Media is statement-level (one event per post), which a constraint trigger cannot be.
    expect(sql).toMatch(
      /create trigger profile_post_media_zz_live\s+after insert on public\.profile_post_media\s+referencing new table as new_rows\s+for each statement/
    )
    for (const caller of LIVE_CALLERS) {
      const body = fn(caller)
      expect(body, caller).toContain('security definer')
      expect(body, caller).toContain("set search_path = ''")
    }
  })

  it('stays silent on cascaded deletes, by what is gone rather than trigger depth', () => {
    // RI cascades run the child rows' AFTER triggers at depth 1, so a depth gate
    // never fires for them. The parent row being gone is what identifies one.
    const cascaded = fn('private.community_live_cascaded')
    expect(cascaded).toContain('not exists (select 1 from public.profile_posts p where p.id = p_post_id)')
    expect(cascaded).toContain('not exists (select 1 from public.profiles pr where pr.id = p_actor)')
    expect(cascaded).toContain('not exists (select 1 from public.profile_post_comments c where c.id = p_parent)')
    expect(fn('private.community_live_on_like')).toContain(
      "if tg_op = 'DELETE' and private.community_live_cascaded(old.post_id, old.profile_id) then"
    )
    expect(fn('private.community_live_on_reaction')).toContain(
      "if tg_op = 'DELETE' and private.community_live_cascaded(old.post_id, old.profile_id) then"
    )
    expect(fn('private.community_live_on_comment')).toContain(
      "if tg_op = 'DELETE' and private.community_live_cascaded(old.post_id, old.profile_id, old.parent_id) then"
    )
    // The counters stay exact through cascades: no gate there.
    expect(fn('private.bump_post_reaction_count')).not.toContain('cascaded')
  })

  it('carries ids and counts only, the body only on edit', () => {
    for (const body of [fn('private.community_live_emit'), ...LIVE_CALLERS.map(fn)]) {
      for (const leak of ['username', 'avatar_url', 'display_name', 'artifact']) {
        expect(body).not.toContain(leak)
      }
    }
    const lines = sql.split('\n').filter((line) => line.includes("'b'"))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line).toContain("'edit'")
    const emit = fn('private.community_live_emit')
    for (const key of ["'rev'", "'like'", "'comment'", "'view'", "'install'", "'rt'", "'rc'"]) {
      expect(emit).toContain(key)
    }
    expect(emit).toContain('limit 12')
  })

  it('lets anyone receive on the topic and nobody send', () => {
    const policies = realtimePolicies()
    expect(policies).toHaveLength(2)
    for (const policy of policies) {
      expect(policy).toMatch(/for select/i)
      expect(policy).toContain("realtime.messages.extension = 'broadcast'")
      expect(policy).toContain("realtime.topic() = 'community:live'")
    }
    expect(policies.some((p) => /to anon\b/.test(p))).toBe(true)
    expect(policies.some((p) => /to authenticated\b/.test(p))).toBe(true)
    expect(sql).not.toMatch(/for insert/i)
  })

  it('zeroes counters on insert, stamps reactions and rate-limits them', () => {
    const zero = fn('private.profile_posts_zero_counters')
    for (const col of ['like_count', 'comment_count', 'view_count', 'install_count', 'reaction_total', 'counts_rev']) {
      expect(zero).toContain(`new.${col}`)
    }
    expect(sql).toContain('create trigger profile_posts_zero_counters\n  before insert on public.profile_posts')
    expect(sql).toContain('create trigger profile_post_reactions_a_stamp\n  before insert on public.profile_post_reactions')
    expect(fn('private.profile_post_reactions_stamp')).toContain('new.created_at := now();')
    expect(sql).toContain("private.community_rate_guard('profile_id', '30', '500')")
    expect(sql).toContain('on public.profile_post_reactions (profile_id, created_at desc)')
    expect(sql).toMatch(/add constraint profile_post_reactions_emoji_shape\s+check \(emoji !~ '\[A-Za-z\[:space:\]\[:cntrl:\]\]'\) not valid;/)
    // The counters are not client-writable.
    expect(sql).not.toMatch(/grant\s+update\s*\([^)]*(reaction_counts|reaction_total|counts_rev)/i)
  })

  it('keeps community_feed on its exact 7-arg signature, counters appended', () => {
    expect(sql).toContain(
      'drop function if exists public.community_feed(text, timestamptz, integer, text, text, text, text);'
    )
    expect(sql).toContain(
      'grant execute on function public.community_feed(text, timestamptz, integer, text, text, text, text)\n  to anon, authenticated;'
    )
    expect(sql).toMatch(/media\s+jsonb,\s+reaction_counts\s+jsonb,\s+reaction_total\s+integer,\s+counts_rev\s+bigint\s+\)/)
  })

  it('defines and grants the discovery reads and the config', () => {
    expect(fn('public.community_trending')).toContain('trend_score          double precision')
    expect(fn('public.community_trending')).toContain("p.created_at > now() - interval '72 hours'")
    expect(fn('public.community_trending')).toContain('least(greatest(coalesce(p_limit, 12), 1), 50)')
    const tags = fn('public.community_trending_tags')
    expect(tags).toContain("p.visibility = 'public'")
    expect(tags).toContain('least(greatest(coalesce(p_hours, 72), 1), 336)')
    expect(tags).toContain('least(greatest(coalesce(p_limit, 12), 1), 30)')
    expect(fn('public.community_live_config')).toContain('security definer')
    expect(sql).toContain('grant execute on function public.community_trending(integer) to anon, authenticated;')
    expect(sql).toContain('grant execute on function public.community_trending_tags(integer, integer) to anon, authenticated;')
    expect(sql).toMatch(/grant execute on function public\.community_live_config\(\) to anon, authenticated/)
    expect(sql).toContain('create index if not exists profile_posts_feed_created_idx')
  })
})
