// @vitest-environment node
//
// The snapshot a private widget share hands the mobile frame (/embed/ws/<id>).
// The route reads with the service role, so the table's RLS does not apply:
// the "sender or recipient, nobody else" rule is re-applied here, and only
// what runs leaves — never the prompt, even from a row that still has one.

import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { assertSafeShareId, readWidgetShareEmbed } from '../../server/utils/widgetShareEmbed'

const ID = '11111111-2222-4333-8444-555555555555'

function fakeDb(row: Record<string, unknown> | null, error: unknown = null) {
  const seen = { select: '', id: '' }
  const chain = {
    select: (columns: string) => { seen.select = columns; return chain },
    eq: (_c: string, v: string) => { seen.id = v; return chain },
    maybeSingle: async () => ({ data: row, error })
  }
  return { db: { from: () => chain } as unknown as SupabaseClient, seen }
}

const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  sender_id: 'alice',
  recipient_id: 'bob',
  title: 'Revenue monitor',
  prompt: 'my private intent',
  code: 'export default 1',
  files: [],
  ...over
})

describe('readWidgetShareEmbed', () => {
  it('hands the snapshot to either party, without the prompt', async () => {
    for (const viewer of ['alice', 'bob']) {
      const { db, seen } = fakeDb(row())
      const embed = await readWidgetShareEmbed(db, viewer, ID)
      expect(embed).toEqual({ id: ID, title: 'Revenue monitor', code: 'export default 1' })
      expect(seen.select).not.toMatch(/\bprompt\b/)
      expect(seen.id).toBe(ID)
    }
  })

  it('is null for anyone else, exactly like a share taken back', async () => {
    expect(await readWidgetShareEmbed(fakeDb(row()).db, 'mallory', ID)).toBeNull()
    expect(await readWidgetShareEmbed(fakeDb(null).db, 'alice', ID)).toBeNull()
  })

  it('keeps a multi-file snapshot whole and drops malformed entries', async () => {
    const files = [{ path: 'index.tsx', code: 'a' }, { path: 'lib.ts', code: 'b' }, { nope: true }]
    const embed = await readWidgetShareEmbed(fakeDb(row({ files })).db, 'bob', ID)
    expect(embed?.files).toEqual(files.slice(0, 2))
  })

  it('has nothing to run without code', async () => {
    expect(await readWidgetShareEmbed(fakeDb(row({ code: '  ' })).db, 'bob', ID)).toBeNull()
  })

  it('reports a failed read as a server error, not as "not found"', async () => {
    await expect(readWidgetShareEmbed(fakeDb(null, { message: 'boom' }).db, 'bob', ID))
      .rejects.toMatchObject({ statusCode: 500 })
  })
})

describe('assertSafeShareId', () => {
  it('accepts a uuid and refuses anything else', () => {
    expect(assertSafeShareId(ID)).toBe(ID)
    expect(() => assertSafeShareId('../w/1')).toThrow()
    expect(() => assertSafeShareId('')).toThrow()
  })
})
