// @vitest-environment node
//
// 0154: photos and videos in private messages. A static scan of the promises
// that keep them private — the bucket is not public, only the thread's people
// read, only the sender writes into their own folder, and the send RPCs check
// every attachment was really uploaded by the caller into this thread.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(join(process.cwd(), 'supabase', 'migrations', '0154_dm_media.sql'), 'utf8')

function fn(name: string): string {
  const start = sql.indexOf(`create or replace function ${name}(`)
  if (start < 0) throw new Error(`no ${name} in 0154`)
  return sql.slice(start, sql.indexOf('$$;', start))
}

describe('0154 dm media', () => {
  it('keeps the bucket private, with the chat limits', () => {
    expect(sql).toMatch(/values \(\s*'dm-media',\s*'dm-media',\s*false,\s*31457280/)
    expect(sql).toContain('set public = false')
    expect(sql).not.toMatch(/'video\/x-msvideo'|'application\//)
  })

  it('lets only the thread read, and only the sender write in their folder', () => {
    const allowed = fn('private.dm_media_allowed')
    expect(allowed).toContain('if p_write and v_owner <> p_uid then')
    expect(allowed).toContain('p_uid not in (v_a, v_b)')
    expect(allowed).toContain('v_a >= v_b')
    expect(allowed).toContain('profile_blocks')
    expect(allowed).toContain('public.can_dm(')
    expect(allowed).toContain('private.is_dm_group_member(v_group, p_uid)')
    for (const policy of ['Thread members read dm media', 'Senders upload dm media']) {
      const at = sql.indexOf(`create policy "${policy}"`)
      const body = sql.slice(at, sql.indexOf(';', at))
      expect(body).toContain("bucket_id = 'dm-media'")
      expect(body).toContain('public.session_meets_mfa()')
      expect(body).toContain('private.dm_media_allowed(')
    }
  })

  it('checks each attachment against storage and the chat limits', () => {
    const check = fn('private.dm_checked_attachments')
    expect(check).toContain("v_path not like p_folder || '/' || p_sender::text || '/%'")
    expect(check).toContain("v_path like '%/../%'")
    expect(check).toContain('from storage.objects o')
    expect(check).toContain('o.owner_id = p_sender::text')
    expect(check).toContain('v_size > 8388608')
    expect(check).toContain('v_size > 31457280')
    expect(check).toContain('> 8 then')
  })

  it('sends through RPCs that run the checks, and keeps direct inserts text-only', () => {
    for (const name of ['public.send_direct_message_media', 'public.send_dm_group_message_media']) {
      const body = fn(name)
      expect(body).toContain('private.dm_checked_attachments(')
      expect(body).toContain('public.session_meets_mfa()')
      expect(body).toContain('private.dm_preview(')
    }
    expect(fn('public.send_direct_message_media')).toContain("'dm/' || v_a::text || '_' || v_b::text")
    expect(sql).toContain("and attachments = '[]'::jsonb")
    expect(sql).toContain('grant execute on function public.send_direct_message_media(uuid, text, jsonb) to authenticated;')
    expect(sql).toContain('grant execute on function public.send_dm_group_message_media(uuid, text, jsonb) to authenticated;')
  })
})
