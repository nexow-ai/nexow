// @vitest-environment node
//
// 0208: room moderation. A static scan of what the migration promises (its behaviour was run
// on postgres:17 over the real 0043/0100/0121/0123/0205 when it was written: roles, the
// outranking rule, mutes, bans keeping people out, slow mode with moderators exempt, the
// five-pin cap, ownership transfer and promotion, reports, and Main's staff):
//   * every new RPC is SECURITY DEFINER with an empty search_path, for signed-in users only;
//   * moderation of a person always goes through the outranking rule; roles are the owner's;
//   * a ban is enforced where people get in: joining a public room, being added, live;
//   * clients read restrictions and the log but write neither; room reports only via the RPC;
//   * existing RPC signatures are untouched (sibling branches share the database);
//   * no block comments (Postgres nests them).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0208_chat_room_moderation.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

const NEW_RPCS = [
  ['public.set_chat_message_pinned', '(uuid, boolean)'],
  ['public.set_chat_room_member_role', '(uuid, uuid, text)'],
  ['public.transfer_chat_room_ownership', '(uuid, uuid)'],
  ['public.mute_chat_room_member', '(uuid, uuid, integer, text)'],
  ['public.unmute_chat_room_member', '(uuid, uuid)'],
  ['public.ban_chat_room_member', '(uuid, uuid, text, integer)'],
  ['public.unban_chat_room_member', '(uuid, uuid)'],
  ['public.kick_chat_room_member', '(uuid, uuid)'],
  ['public.set_chat_room_slow_mode', '(uuid, integer)'],
  ['public.report_chat_room_content', '(uuid, uuid, text, text)'],
  ['public.chat_room_open_reports', '(uuid)'],
  ['public.dismiss_chat_room_reports', '(uuid, uuid)']
] as const

describe('0208 room moderation', () => {
  it('has no block comments', () => {
    expect(sql).not.toMatch(/\/\*/)
  })

  it('runs every new RPC as definer with an empty search_path, for signed-in users only', () => {
    for (const [name, args] of NEW_RPCS) {
      const body = fn(name)
      expect(body).toContain('security definer')
      expect(body).toContain("set search_path = ''")
      expect(sql).toContain(`revoke all on function ${name}${args} from public, anon;`)
      expect(sql).toContain(`grant execute on function ${name}${args} to authenticated;`)
    }
  })

  it('acts on a person only through the outranking rule', () => {
    for (const name of ['public.mute_chat_room_member', 'public.unmute_chat_room_member', 'public.ban_chat_room_member', 'public.kick_chat_room_member']) {
      expect(fn(name)).toContain('private.chat_room_outranks(p_room, v_uid, p_profile)')
    }
    expect(fn('public.delete_chat_message')).toContain('private.chat_room_outranks(v_msg.room_id, v_uid, v_msg.sender_id)')
    const outranks = fn('private.chat_room_outranks')
    expect(outranks).toContain('p_actor <> p_target')
    expect(outranks).toContain('private.chat_room_rank(p_room, p_actor) > private.chat_room_rank(p_room, p_target)')
  })

  it('leaves roles and ownership to the owner, one owner per room', () => {
    expect(fn('public.set_chat_room_member_role')).toContain('private.is_chat_room_owner(p_room, v_uid)')
    expect(fn('public.transfer_chat_room_ownership')).toContain('private.is_chat_room_owner(p_room, v_uid)')
    expect(sql).toMatch(/create unique index if not exists chat_room_members_one_owner[\s\S]*where role = 'owner'/)
    expect(sql).toContain("check (role in ('owner', 'moderator', 'member'))")
    expect(fn('private.chat_room_promote_owner')).toContain("order by (role = 'moderator') desc, joined_at asc")
  })

  it('keeps a banned person out everywhere they could get in', () => {
    expect(fn('public.join_public_room')).toContain("private.chat_room_restricted(p_room, v_uid, 'ban')")
    expect(fn('public.add_private_room_member')).toContain("private.chat_room_restricted(p_room, p_profile, 'ban')")
    expect(fn('public.room_live_status')).toContain('private.can_read_chat_room(p_room_id, v_uid)')
    expect(fn('private.can_read_chat_room')).toContain("not private.chat_room_restricted(p_room, p_profile, 'ban')")
    expect(fn('public.ban_chat_room_member')).toContain('delete from public.chat_room_members')
    expect(fn('public.ban_chat_room_member')).toContain("raise exception 'main_room'")
  })

  it('mutes the muted and slows everyone but moderators', () => {
    const send = fn('public.send_chat_message')
    expect(send).toContain("private.chat_room_restricted(p_room, v_sender, 'mute')")
    expect(send).toMatch(/private\.chat_room_rank\(p_room, v_sender\) < 2[\s\S]*hit_rate_limit\('room_slow:'/)
    expect(fn('public.set_chat_room_slow_mode')).toContain('p_seconds not in (0, 5, 10, 30, 60, 300, 900, 3600)')
  })

  it('caps pins at five per room, serialized on the room row', () => {
    const pin = fn('public.set_chat_message_pinned')
    expect(pin).toContain('for update')
    expect(pin).toMatch(/>= 5 then\s+raise exception 'pin_limit'/)
  })

  it('gives clients read-only restrictions and log, and room reports only through the RPC', () => {
    expect(sql).toContain('revoke all on table public.chat_room_restrictions, public.chat_room_mod_log from anon, authenticated;')
    expect(sql).toContain('grant select on table public.chat_room_restrictions, public.chat_room_mod_log to authenticated;')
    expect(sql).toMatch(/Users create their own reports[\s\S]*target_kind in \('post', 'comment', 'profile'\)/)
    expect(fn('public.chat_room_open_reports')).not.toContain('reporter_id')
  })

  it('keeps the existing RPCs\' signatures', () => {
    expect(sql).toContain('create or replace function public.send_chat_message(\n  p_room       uuid,\n  p_kind       text,\n  p_body       text default null,\n  p_media_url  text default null,\n  p_media_meta jsonb default null\n)')
    expect(sql).not.toMatch(/drop function/i)
  })
})
