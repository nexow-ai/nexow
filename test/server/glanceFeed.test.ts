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
import { normalizeGlance } from '~/native/glanceContract'
import {
  MAX_GLANCE_FEED_TOKENS,
  parseGlanceFeedIds,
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
    // Always a different string: rewriting the tail to a fixed `xx` was a no-op whenever
    // the token already ended in `xx`.
    const tampered = `${token.slice(0, -1)}${token.endsWith('x') ? 'y' : 'x'}`
    expect(await resolveGlanceFeedToken(db, tampered)).toBeNull()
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
  it('binds native summaries to their source version across a head replacement', async () => {
    const db = fakeDb({user_docs:[
      doc('alice','widget','matching',{activeVersionId:'v1'}),
      {...doc('alice','glance','matching',metric('1')),origin:'native-glance:v1'},
      doc('alice','widget','replaced',{activeVersionId:'v2'}),
      {...doc('alice','glance','replaced',metric('old')),origin:'native-glance:v1'},
      doc('alice','widget','legacy',{activeVersionId:'v2'}),
      {...doc('alice','glance','legacy',metric('2')),origin:'glance'}
    ]})
    const feed=await readGlanceFeed(db,'alice',42)
    expect(feed.widgets.replaced).toEqual({versionId:'v2'})
    expect(feed.glances).toEqual({matching:metric('1'),legacy:metric('2')})
  })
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
    expect(feed.glances).toEqual({ 'w-1': metric('5') })
    expect(feed.widgets).toHaveProperty('w-1')
    expect(feed.widgets).not.toHaveProperty('w-gone')
    expect(feed.widgets).not.toHaveProperty('w-b')
  })

  it('hands out only what a template can draw, even from a row written around the contract', async () => {
    const db = fakeDb({
      user_docs: [
        doc('alice', 'widget', 'w-ok', {}),
        doc('alice', 'widget', 'w-bad', {}),
        doc('alice', 'widget', 'w-long', {}),
        doc('alice', 'glance', 'w-ok', metric('5')),
        doc('alice', 'glance', 'w-bad', { v: 1, template: 'metric', updatedAt: 1 }),
        doc('alice', 'glance', 'w-long', { v: 1, template: 'quote', text: 'x'.repeat(5000), updatedAt: 7, junk: { deep: true } })
      ]
    })
    const { glances } = await readGlanceFeed(db, 'alice', 42)
    expect(Object.keys(glances).sort()).toEqual(['w-long', 'w-ok'])
    expect(glances['w-long']).not.toHaveProperty('junk')
    expect((glances['w-long'] as { text: string }).text.length).toBeLessThan(5000)
    // The stamp is the one stored, not the feed's clock.
    expect(glances['w-long']!.updatedAt).toBe(7)
  })

  it('passes every stored glance through unchanged, since storing already normalized it', async () => {
    const inputs = [
      { template: 'metric', value: 41250.5, unit: 'USD', delta: '+2.4%', subtitle: 'BTC', title: 'Bitcoin', accent: 'teal', staleAfter: 900 },
      { template: 'progress', value: 6, goal: 8, label: 'glasses' },
      { template: 'list', items: [{ label: 'A', value: '1' }, { label: 'B', value: '2' }] },
      { template: 'sparkline', points: [1, 3, 2, 5], value: '5' },
      { template: 'countdown', target: 1_900_000_000, label: 'Launch' },
      { template: 'quote', text: 'Stay hungry', author: 'Someone' }
    ]
    const rows: Row[] = []
    const stored: Record<string, unknown> = {}
    inputs.forEach((input, i) => {
      const result = normalizeGlance(input, 1000 + i)
      if (!result.ok) throw new Error(`${input.template}: ${result.error}`)
      stored[`w-${i}`] = result.glance
      rows.push(doc('alice', 'widget', `w-${i}`, {}), doc('alice', 'glance', `w-${i}`, JSON.parse(JSON.stringify(result.glance))))
    })
    const { glances } = await readGlanceFeed(fakeDb({ user_docs: rows }), 'alice', 42)
    expect(JSON.parse(JSON.stringify(glances))).toEqual(JSON.parse(JSON.stringify(stored)))
  })
  it('limits background reads to opted-in ids, within the token account', async () => {
    const db = fakeDb({ user_docs: [
      doc('alice','widget','w-1',{activeVersionId:'v2'}), doc('alice','glance','w-1',metric('1')),
      doc('alice','widget','w-2',{}), doc('alice','glance','w-2',metric('2')),
      doc('bob','widget','w-b',{}), doc('bob','glance','w-b',metric('3')),
    ] })
    const feed = await readGlanceFeed(db,'alice',42,parseGlanceFeedIds('w-1,w-b'))
    expect(feed.widgets).toEqual({'w-1':{versionId:'v2'}})
    expect(feed.glances).toEqual({'w-1':metric('1')})
    expect(parseGlanceFeedIds('w-1,w-1')).toEqual(['w-1'])
    expect(() => parseGlanceFeedIds('../private')).toThrow()
    expect(() => parseGlanceFeedIds(Array.from({length:31},(_,i)=>`w-${i}`).join(','))).toThrow()
  })

})
