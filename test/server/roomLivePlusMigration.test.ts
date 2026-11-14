// @vitest-environment node
//
// 0211: room live, round two. A static scan of what the migration promises (its behaviour was
// run on postgres:17 with a realtime stub when written: schedule rules, RSVPs, reminders sent
// once, a live linking its schedule, member + follower notifications deduped and honouring
// notify levels, bans and blocks, Discover for anonymous viewers, the stage's permissions and
// cap, reactions' allowlist and budgets, the reader-only topic, quiet sessions closed):
//   * rooms_tick is the service role's alone; live_rooms_now is the one RPC anon may call;
//   * the follower fan-out is for public rooms, rate-limited per host and capped;
//   * the stage table is in realtime (rows change state, never get deleted);
//   * nobody sends on room-live:% — there's only a SELECT policy, fed by a definer;
//   * start_room_live keeps its signature.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0211_chat_room_live_plus.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')

function fn(name: string): string {
  const start = sql.search(new RegExp(`create (or replace )?function ${name.replace('.', '\\.')}\\(`))
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('0211 room live plus', () => {
  it('has no block comments', () => {
    expect(sql).not.toMatch(/\/\*/)
  })

  it('keeps the tick to the service role and opens only Discover to anon', () => {
    expect(sql).toContain('revoke all on function public.rooms_tick() from public, anon, authenticated;')
    expect(sql).toContain('grant execute on function public.rooms_tick() to service_role;')
    expect(sql).toContain('grant execute on function public.live_rooms_now(integer) to anon, authenticated;')
    const anonGrants = [...sql.matchAll(/grant execute on function (\S+) to anon/g)].map((m) => m[1])
    expect(anonGrants).toEqual(['public.live_rooms_now(integer)'])
  })

  it('reminds RSVPs once, claiming schedules without double work', () => {
    const tick = fn('public.rooms_tick')
    expect(tick).toContain('for update skip locked')
    expect(tick).toContain("'room_live_soon'")
    expect(tick).toContain('reminded_at = now()')
  })

  it('fans out to followers only for public rooms, rate-limited and capped, deduped', () => {
    const start = fn('public.start_room_live')
    expect(start).toMatch(/if v_room\.kind = 'public' then\s+select l\.allowed into v_fanout from public\.hit_rate_limit\('room_live_fanout:'/)
    expect(start).toContain('limit 500')
    expect(start).toContain("m.notify_level = 'all'")
    expect(start).toContain('not private.chat_room_blocked(r.profile_id, v_uid)')
    expect(start).toContain('group by r.profile_id')
    expect(sql).toContain('create or replace function public.start_room_live(\n  p_room_id   uuid,\n  p_sources   jsonb,\n  p_recording boolean default false\n)')
  })

  it('puts the stage in realtime and limits it to three', () => {
    expect(sql).toContain('alter publication supabase_realtime add table public.chat_room_live_stage')
    expect(fn('public.invite_to_live_stage')).toContain(">= 3 then\n    raise exception 'stage_full'")
    expect(fn('public.invite_to_live_stage')).toContain('v_s.host_id is distinct from v_uid')
  })

  it('lets readers receive reactions and nobody send them directly', () => {
    expect(sql).toContain('create policy "Room readers receive live reactions"')
    expect(sql).not.toMatch(/on realtime\.messages for insert/)
    const send = fn('public.send_live_reaction')
    expect(send).toContain("p_emoji not in (")
    expect(send).toMatch(/hit_rate_limit\('live_react:'/)
    expect(send).toContain("'room-live:' || v_s.room_id::text")
    expect(fn('private.room_live_topic_room')).toContain('exception when others then')
  })
})
