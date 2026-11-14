// @vitest-environment node
//
// 0210: getting into rooms and finding them. A static scan of what the migration promises
// (its behaviour was run on postgres:17 when written: who may create links, every preview
// status, redeem refusing bans, blocks, used-up / expired / demoted links, idempotent joins,
// the directory's sorts, category filter and escaped search):
//   * only the sha256 of a token is stored, and clients can't read it;
//   * links are for private rooms, made by moderators, expiring, capped, and revocable;
//   * redeeming skips the friends rule but never a ban, a block, or the member cap;
//   * the directory is SECURITY INVOKER — RLS stays the boundary;
//   * create_chat_room gains a defaulted category through DROP + CREATE.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FILE = '0210_chat_room_access.sql'
const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', FILE), 'utf8')

function fn(name: string): string {
  const start = sql.search(new RegExp(`create (or replace )?function ${name.replace('.', '\\.')}\\(`))
  if (start < 0) throw new Error(`no ${name} in ${FILE}`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('0210 room access', () => {
  it('has no block comments', () => {
    expect(sql).not.toMatch(/\/\*/)
  })

  it('stores only a token\'s hash, which clients cannot read', () => {
    expect(fn('private.chat_room_invite_hash')).toContain("encode(sha256(convert_to(")
    expect(sql).toContain("check (token_hash ~ '^[0-9a-f]{64}$')")
    expect(sql).toContain('revoke all on table public.chat_room_invites from anon, authenticated;')
    const grant = sql.slice(sql.indexOf('grant select (id, room_id'), sql.indexOf('to authenticated;', sql.indexOf('grant select (id, room_id')))
    expect(grant).not.toContain('token_hash')
  })

  it('makes links only for private rooms, by moderators, expiring and capped', () => {
    const create = fn('public.create_chat_room_invite')
    expect(create).toContain("v_kind <> 'private'")
    expect(create).toContain('private.can_moderate_chat_room(p_room, v_uid)')
    expect(create).toContain('p_expires_hours > 720')
    expect(create).toContain('>= 20 then')
    expect(create).toMatch(/hit_rate_limit\('room_invite:'/)
  })

  it('redeems past the friends rule but never past a ban, a block or the cap', () => {
    const redeem = fn('public.redeem_chat_room_invite')
    expect(redeem).not.toContain('are_friends')
    expect(redeem).toContain("private.chat_room_restricted(v_room.id, v_uid, 'ban')")
    expect(redeem).toContain('private.chat_room_blocked(v_inv.created_by, v_uid)')
    expect(redeem).toContain('>= 50 then')
    expect(redeem).toContain('private.can_moderate_chat_room(v_inv.room_id, v_inv.created_by)')
    expect(redeem).toContain('for update')
  })

  it('previews for anyone, the room only when the link works', () => {
    expect(sql).toContain('grant execute on function public.chat_room_invite_preview(text) to anon, authenticated;')
    expect(fn('public.chat_room_invite_preview')).toContain("v_status not in ('ok', 'member', 'full')")
  })

  it('lists the directory with the caller\'s own rights', () => {
    const dir = fn('public.chat_room_directory')
    expect(dir).toContain('security invoker')
    expect(dir).toContain("r.kind = 'public'")
    expect(dir).toContain("interval '90 seconds'")
  })

  it('adds the category to create_chat_room with a default', () => {
    expect(sql).toContain('drop function if exists public.create_chat_room(text, text, text, uuid[], text, text);')
    expect(fn('public.create_chat_room')).toContain('p_category    text default null')
    expect(sql).toContain('grant execute on function public.create_chat_room(text, text, text, uuid[], text, text, text) to authenticated;')
  })
})
