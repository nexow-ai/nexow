// @vitest-environment node
//
// The glance feed: what a home screen widget reads with the app closed.
// What must hold:
//   * the table only ever holds the token's sha256, never the token;
//   * a token reads its own account's glances and nothing else, and only of
//     widgets that still exist;
//   * revoked (sign-out) or replaced (next sign-in) means it reads nothing;
//   * an account keeps at most MAX_GLANCE_FEED_TOKENS live ones.
import { describe, expect, it } from 'vitest'
import {
  MAX_GLANCE_FEED_TOKENS,
  hashGlanceFeedToken,
  isGlanceFeedToken,
  issueGlanceFeedToken,
  mintGlanceFeedToken,
  readGlanceFeed,
  resolveGlanceFeedToken,
  revokeGlanceFeedToken
} from '~~/server/utils/glanceFeed'

type Row = Record<string, unknown>

/** A tiny in-memory PostgREST: eq / is / in filters, order, update, insert. */
function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0
  const db = {
    from(table: string) {
      const rows = (tables[table] ??= [])
      const filters: ((r: Row) => boolean)[] = []
      let patch: Row | null = null
      let order: { col: string, asc: boolean } | null = null
      const matching = () => {
        const out = rows.filter((r) => filters.every((f) => f(r)))
        if (order) {
          const { col, asc } = order
          out.sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1))
        }
        return out
      }
      const run = () => {
        const hit = matching()
        if (patch) for (const r of hit) Object.assign(r, patch)
        return { data: hit.map((r) => ({ ...r })), error: null }
      }
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
        is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
        in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
        order: (col: string, o?: { ascending?: boolean }) => ((order = { col, asc: o?.ascending !== false }), q),
        update: (p: Row) => ((patch = p), q),
        insert: async (row: Row) => {
          rows.push({ id: `t${++seq}`, created_at: new Date(Date.now() + seq).toISOString(), revoked_at: null, last_used_at: null, ...row })
          return { error: null }
        },
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad)
      }
      return q
    }
  }
  return db as never
}

const doc = (user: string, collection: string, id: string, data: unknown, deleted = false): Row => ({
  user_id: user, collection, doc_id: id, data, deleted
})
const metric = (value: string) => ({ v: 1, template: 'metric', value, updatedAt: 1 })

describe('glance feed tokens', () => {
  it('mints prefixed, url-safe tokens and stores only their hash', async () => {
    const { token, hash } = mintGlanceFeedToken(new Uint8Array(32).fill(250))
    expect(isGlanceFeedToken(token)).toBe(true)
    expect(token).toMatch(/^ngf_[A-Za-z0-9_-]+$/)
    expect(hash).toBe(hashGlanceFeedToken(token))
    expect(hash).toMatch(/^[0-9a-f]{64}$/)

    const tables: Record<string, Row[]> = {}
    const issued = await issueGlanceFeedToken(fakeDb(tables), 'alice', { label: 'iPhone' })
    const stored = tables.glance_feed_tokens!
    expect(stored).toHaveLength(1)
    expect(JSON.stringify(stored)).not.toContain(issued)
    expect(stored[0]).toMatchObject({ user_id: 'alice', token_hash: hashGlanceFeedToken(issued), label: 'iPhone' })
  })

  it('resolves a live token to its account, and nothing once revoked', async () => {
    const db = fakeDb({})
    const token = await issueGlanceFeedToken(db, 'alice')
    expect(await resolveGlanceFeedToken(db, token)).toBe('alice')
    expect(await resolveGlanceFeedToken(db, `${token.slice(0, -2)}xx`)).toBeNull()
    expect(await revokeGlanceFeedToken(db, token)).toBe(true)
    expect(await resolveGlanceFeedToken(db, token)).toBeNull()
    expect(await revokeGlanceFeedToken(db, token)).toBe(false)
  })

  it('retires the token it replaces, but only one of the same account', async () => {
    const db = fakeDb({})
    const mine = await issueGlanceFeedToken(db, 'alice')
    const theirs = await issueGlanceFeedToken(db, 'bob')
    const next = await issueGlanceFeedToken(db, 'alice', { replaces: mine })
    expect(await resolveGlanceFeedToken(db, mine)).toBeNull()
    expect(await resolveGlanceFeedToken(db, next)).toBe('alice')
    await issueGlanceFeedToken(db, 'alice', { replaces: theirs })
    expect(await resolveGlanceFeedToken(db, theirs)).toBe('bob')
  })

  it('keeps at most the newest MAX_GLANCE_FEED_TOKENS live per account', async () => {
    const db = fakeDb({})
    const tokens: string[] = []
    for (let i = 0; i < MAX_GLANCE_FEED_TOKENS + 2; i++) tokens.push(await issueGlanceFeedToken(db, 'alice'))
    const live = await Promise.all(tokens.map((t) => resolveGlanceFeedToken(db, t)))
    expect(live.slice(0, 2)).toEqual([null, null])
    expect(live.slice(2).every((u) => u === 'alice')).toBe(true)
  })
})

describe('readGlanceFeed', () => {
  it("returns the account's glances of live widgets only", async () => {
    const db = fakeDb({
      user_docs: [
        doc('alice', 'widget', 'w-1', {}),
        doc('alice', 'widget', 'w-gone', {}, true),
        doc('alice', 'glance', 'w-1', metric('5')),
        doc('alice', 'glance', 'w-gone', metric('9')),
        doc('alice', 'glance', 'w-cleared', null, true),
        doc('bob', 'widget', 'w-b', {}),
        doc('bob', 'glance', 'w-b', metric('7'))
      ]
    })
    const feed = await readGlanceFeed(db, 'alice', 42)
    expect(feed).toEqual({ v: 1, at: 42, glances: { 'w-1': metric('5') } })
  })
})
