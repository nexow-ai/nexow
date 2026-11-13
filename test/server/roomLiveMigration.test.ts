// @vitest-environment node
//
// 0205: room live sessions. A static scan of what the migration promises (its behaviour was
// run on postgres:17 with stubs when it was written: owner/non-owner, Main, staleness,
// notifications once per 30 min, the recording URL check):
//   * every RPC is SECURITY DEFINER with an empty search_path, executable by signed-in users
//     only; the helper that closes a session is private and executable by nobody;
//   * going live is the OWNER's (members role) and never Main's, rate limited;
//   * clients only READ sessions; the `live` message kind can't be forged through the
//     public send RPC (it isn't in its list) and needs media_meta;
//   * the notification type list is 0179's whole list plus room_live;
//   * no block comments (Postgres nests them — 0204's lesson).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0205_chat_room_live.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

const PUBLIC_RPCS = [
  ['public.start_room_live', '(uuid, jsonb, boolean)'],
  ['public.heartbeat_room_live', '(uuid)'],
  ['public.end_room_live', '(uuid, text, integer)'],
  ['public.room_live_status', '(uuid)']
] as const

describe('0205 room live sessions', () => {
  it('has no block comments', () => {
    expect(sql).not.toMatch(/\/\*/)
  })

  it('runs every RPC as definer with an empty search_path, for signed-in users only', () => {
    for (const [name, args] of PUBLIC_RPCS) {
      const body = fn(name)
      expect(body).toContain('security definer')
      expect(body).toContain("set search_path = ''")
      expect(sql).toContain(`revoke all on function ${name}${args} from public, anon;`)
      expect(sql).toContain(`grant execute on function ${name}${args} to authenticated;`)
    }
    const close = fn('private.close_room_live')
    expect(close).toContain('security definer')
    expect(sql).toContain('revoke all on function private.close_room_live(uuid, text, integer) from public;')
    expect(sql).not.toMatch(/grant execute on function private\.close_room_live/)
  })

  it('lets only the owner go live, never in Main, and rate limits it', () => {
    const start = fn('public.start_room_live')
    expect(start).toContain("v_room.kind = 'main'")
    expect(start).toContain('private.is_chat_room_owner(p_room_id, v_uid)')
    expect(start).not.toContain('creator_id')
    expect(start).toMatch(/hit_rate_limit\('room_live:'/)
    expect(start).toContain("raise exception 'not_owner'")
  })

  it('notifies at most once per half hour per room, and caps the fan-out', () => {
    const start = fn('public.start_room_live')
    expect(start).toContain("interval '30 minutes'")
    expect(start).toMatch(/if not v_recent then[\s\S]*'room_live'[\s\S]*limit 200/)
  })

  it('lets only the host keep a session alive or end it, and caps it at 4 hours', () => {
    expect(fn('public.heartbeat_room_live')).toContain('v_s.host_id is distinct from v_uid')
    expect(fn('public.heartbeat_room_live')).toContain("interval '4 hours'")
    expect(fn('public.end_room_live')).toContain('v_s.host_id is distinct from v_uid')
  })

  it("accepts a recording only from the host's own room-live folder", () => {
    const end = fn('public.end_room_live')
    expect(end).toContain("'/profile-posts/' || v_uid::text || '/room-live/'")
    expect(end).toContain("not like 'https://%'")
  })

  it('answers status only to readers of the room, and closes a quiet session', () => {
    const status = fn('public.room_live_status')
    expect(status).toContain("v_kind in ('main', 'public') or private.is_chat_room_member(p_room_id, v_uid)")
    expect(status).toContain("interval '90 seconds'")
    expect(status).toContain('perform private.close_room_live')
  })

  it('gives clients SELECT on sessions and nothing else', () => {
    expect(sql).toContain('revoke all on table public.chat_room_live_sessions from anon, authenticated;')
    expect(sql).toContain('grant select on table public.chat_room_live_sessions to authenticated;')
    expect(sql).toContain('enable row level security')
    expect(sql).toMatch(/create unique index if not exists chat_room_live_sessions_one_open[\s\S]*where ended_at is null/)
  })

  it('adds the live message kind with a payload of its own', () => {
    expect(sql).toContain("check (kind in ('text', 'image', 'video', 'gif', 'sticker', 'live'))")
    expect(sql).toContain("when 'live'    then media_meta is not null and body is null and media_url is null")
  })

  it("keeps 0179's whole notification type list and adds room_live", () => {
    const list = sql.slice(sql.indexOf('profile_notifications_type_check\n    check'))
    for (const type of ['like', 'comment', 'follow', 'mention', 'reply', 'install', 'connection_request', 'connection_accepted', 'comment_like', 'collab_invite', 'dao_result', 'dao_bounty', 'dao_alert', 'room_live']) {
      expect(list).toContain(`'${type}'`)
    }
  })
})
