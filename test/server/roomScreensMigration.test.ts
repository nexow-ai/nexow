// @vitest-environment node
//
// 0212: a live screen pinned to a room. A static scan of what the migration promises (its
// behaviour was run on postgres:17 over the real 0129 when written: who may attach, moving
// between rooms, notices that skip the conversation, snapshots and docs for readers only and
// never the conversation, detaching when the session ends):
//   * spectators are never on the collab roster and never on screen-collab:% — 0129's
//     policies are untouched; they get notices on room-screen:%, which nobody may send on;
//   * notices carry what changed, never the data, and can't fail the collab write;
//   * widget-chat stays with the roster, everywhere.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0212_chat_room_screens.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')
/** The SQL without its `--` comments (which name the collab channel to say it's left alone). */
const code = sql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n')

function fn(name: string): string {
  const start = sql.search(new RegExp(`create (or replace )?function ${name.replace('.', '\\.')}\\(`))
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('0212 room screens', () => {
  it('has no block comments', () => {
    expect(sql).not.toMatch(/\/\*/)
  })

  it('leaves the collab roster, its policies and its channel alone', () => {
    expect(code).not.toMatch(/screen_collab_members/)
    expect(code).not.toMatch(/screen-collab:/)
    expect(code).not.toMatch(/(create|drop) policy[^;]*on public\.screen_collab/i)
  })

  it('lets a room moderator attach only a live screen they own, never in Main', () => {
    const attach = fn('public.attach_room_screen')
    expect(attach).toContain('private.can_moderate_chat_room(p_room, v_uid)')
    expect(attach).toContain("v_s.owner_id <> v_uid")
    expect(attach).toContain("v_s.status <> 'live'")
    expect(attach).toContain("raise exception 'main_room'")
  })

  it('sends notices, not data, and never fails the write that fired them', () => {
    const notify = fn('private.room_screen_notify')
    expect(notify).not.toMatch(/'data'/)
    expect(notify).toContain("'widget-chat'")
    expect(notify).toContain('exception when others then')
    expect(sql).toContain('create policy "Room readers receive screen notices"')
    expect(sql).not.toMatch(/on realtime\.messages for insert/)
  })

  it('reads for room readers only, rate-limited, without the conversation', () => {
    for (const name of ['public.room_screen_snapshot', 'public.room_screen_docs']) {
      const body = fn(name)
      expect(body).toContain('private.can_read_chat_room(p_room, v_uid)')
      expect(body).toContain("<> 'widget-chat'")
      expect(body).toMatch(/hit_rate_limit\('room_screen/)
      expect(body).toContain('private.chat_room_blocked(v_s.owner_id, v_uid)')
    }
  })
})
