// @vitest-environment node
//
// 0209: conversation in rooms. A static scan of what the migration promises (its behaviour
// was run on postgres:17 over the real room migrations when written: mention and reply
// notifications with blocks and notify levels, Main's recent-poster rule, edits notifying
// only new names and refusing after the window, reaction counts, caps and policies):
//   * reactions: clients write their own rows under RLS, the room comes from the message, and
//     the table stays OUT of realtime (counts ride the message UPDATE stream instead);
//   * send_chat_message gains a defaulted p_reply_to through DROP + CREATE, so every named
//     call keeps resolving; edit_chat_message is the sender's own text, in the window;
//   * mentions only reach people who can read the room and haven't silenced it, never across
//     a block, and a sender's mentions are budgeted;
//   * the notification type list is the whole previous list plus the three room types.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0209_chat_room_conversation.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')

function fn(name: string): string {
  const start = sql.search(new RegExp(`create (or replace )?function ${name.replace('.', '\\.')}\\(`))
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('0209 room conversation', () => {
  it('has no block comments', () => {
    expect(sql).not.toMatch(/\/\*/)
  })

  it('keeps reactions out of realtime and lets clients write only their own', () => {
    expect(sql).not.toMatch(/alter publication supabase_realtime add table public\.chat_room_message_reactions/)
    expect(sql).toContain('revoke all on table public.chat_room_message_reactions from anon, authenticated;')
    expect(sql).toContain('grant select, insert, delete on table public.chat_room_message_reactions to authenticated;')
    expect(sql).toMatch(/Members react as themselves[\s\S]*user_id = \(select auth\.uid\(\)\)[\s\S]*chat_room_restricted\(room_id, \(select auth\.uid\(\)\), 'mute'\)/)
    expect(fn('private.chat_room_reaction_before')).toContain('new.room_id := v_room')
    expect(fn('private.chat_room_reaction_before')).toContain("raise exception 'reaction_limit'")
  })

  it('adds the reply parameter with a default, replacing the old signature', () => {
    expect(sql).toContain('drop function if exists public.send_chat_message(uuid, text, text, text, jsonb);')
    expect(sql).toContain('p_reply_to   uuid default null')
    expect(sql).toContain('grant execute on function public.send_chat_message(uuid, text, text, text, jsonb, uuid) to authenticated;')
    expect(fn('public.send_chat_message')).toContain("raise exception 'reply_unavailable'")
  })

  it('lets only the sender edit their own text, within the window', () => {
    const edit = fn('public.edit_chat_message')
    expect(edit).toContain('security definer')
    expect(edit).toContain("v_msg.sender_id <> v_uid")
    expect(edit).toContain("v_msg.kind <> 'text'")
    expect(edit).toContain('private.chat_room_edit_window()')
    expect(edit).toContain('private.notify_room_mentions(v_uid, v_msg.room_id, v_msg.id, v_body, v_msg.body)')
    expect(sql).toContain('grant execute on function public.edit_chat_message(uuid, text) to authenticated;')
  })

  it('notifies only people who can read the room and haven\'t silenced it', () => {
    const mentions = fn('private.notify_room_mentions')
    expect(mentions).toContain('not private.chat_room_blocked(pr.id, p_actor)')
    expect(mentions).toContain("private.chat_room_notifiable(p_room, pr.id, 'mention')")
    expect(mentions).toMatch(/hit_rate_limit\('room_mentions:'/)
    expect(mentions).toContain('limit 10')
    const notifiable = fn('private.chat_room_notifiable')
    expect(notifiable).toContain('private.can_read_chat_room(p_room, p_profile)')
    expect(notifiable).toContain("interval '30 days'")
    expect(notifiable).toContain("when 'none' then false")
  })

  it("keeps the whole notification type list and adds the room types", () => {
    const list = sql.slice(sql.indexOf('profile_notifications_type_check\n    check'))
    for (const type of ['like', 'comment', 'follow', 'mention', 'reply', 'install', 'connection_request', 'connection_accepted', 'comment_like', 'collab_invite', 'dao_result', 'dao_bounty', 'dao_alert', 'room_live', 'room_mention', 'room_reply', 'room_live_soon']) {
      expect(list).toContain(`'${type}'`)
    }
  })
})
