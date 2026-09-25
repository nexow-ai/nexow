// @vitest-environment node
//
// 0155: editing and deleting private messages. A static scan of the rules that
// make it safe — only the author edits or takes back, each within its window,
// a deleted message loses its text, files and reactions, "delete for me" is
// invisible to the other side, and a reader can no longer rewrite a message
// they received. The behaviour itself was run against a local Postgres when
// the migration was written.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', '0155_dm_edit_delete.sql'), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in 0155`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

function policy(name: string): string {
  const at = sql.indexOf(`create policy "${name}"`)
  if (at < 0) throw new Error(`no policy ${name} in 0155`)
  return sql.slice(at, sql.indexOf(';', at))
}

describe('0155 dm edit and delete', () => {
  it('keeps the windows short: 15 minutes to edit, 48 hours to take back', () => {
    expect(fn('private.dm_edit_window')).toContain("interval '15 minutes'")
    expect(fn('private.dm_unsend_window')).toContain("interval '48 hours'")
  })

  it('lets only the author edit, inside the window, and never a deleted message', () => {
    for (const name of ['public.edit_direct_message', 'public.edit_dm_group_message']) {
      const body = fn(name)
      expect(body).toContain('security definer')
      expect(body).toContain('public.session_meets_mfa()')
      expect(body).toContain('v_msg.sender_id <> v_uid')
      expect(body).toContain('v_msg.deleted_at is not null')
      expect(body).toContain('> private.dm_edit_window()')
      expect(body).toContain('edited_at = now()')
    }
    // A 1:1 edit also stops at a block, like a send.
    expect(fn('public.edit_direct_message')).toContain('profile_blocks')
    expect(fn('public.edit_dm_group_message')).toContain('private.is_dm_group_member(')
  })

  it('takes a message back for everyone: author only, in the window, emptied', () => {
    for (const name of ['public.delete_direct_message', 'public.delete_dm_group_message']) {
      const body = fn(name)
      const everyone = body.slice(body.indexOf('if v_msg.sender_id <> v_uid then'))
      expect(everyone).toContain('> private.dm_unsend_window()')
      expect(everyone).toContain("set body = '', attachments = '[]'::jsonb, deleted_at = now()")
      // The client removes the files: the RPC hands back what they were.
      expect(everyone).toContain('private.dm_attachment_paths(v_msg.attachments)')
    }
    expect(fn('public.delete_direct_message')).toContain('delete from public.dm_message_reactions')
  })

  it('hides a message for one person without telling the other', () => {
    for (const name of ['public.delete_direct_message', 'public.delete_dm_group_message']) {
      expect(fn(name)).toContain('insert into public.dm_message_hides')
    }
    expect(policy('People read their own hides')).toContain('(select auth.uid()) = profile_id')
    expect(policy('Participants read their messages')).toContain('h.message_id = dm_messages.id')
    expect(policy('Members read group messages')).toContain('h.group_message_id = dm_group_messages.id')
    // The 0025 block rule survives the rewrite of the read policy.
    expect(policy('Participants read their messages')).toContain('profile_blocks')
    // Writes only through the RPCs.
    expect(sql).toContain('grant select on table public.dm_message_hides to authenticated;')
    expect(sql).not.toMatch(/grant [^;]*insert[^;]*dm_message_hides/)
  })

  it('stops a reader from rewriting a message they received', () => {
    expect(sql).toContain('revoke update on table public.dm_messages from authenticated;')
    expect(sql).toContain('grant update (read_at) on table public.dm_messages to authenticated;')
  })

  it('keeps the inbox line true after an edit or a delete', () => {
    expect(fn('private.dm_refresh_conversation_preview')).toContain('private.dm_deleted_preview()')
    expect(fn('private.dm_refresh_group_preview')).toContain('private.dm_deleted_preview()')
    expect(fn('public.edit_direct_message')).toContain('private.dm_refresh_conversation_preview(')
    expect(fn('public.delete_dm_group_message')).toContain('private.dm_refresh_group_preview(')
  })

  it('refuses a reaction on a message that was taken back', () => {
    expect(policy('Users add their own reactions')).toContain('m.deleted_at is null')
  })
})
