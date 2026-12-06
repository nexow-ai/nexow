// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { decodeDaoProposalCursor, encodeDaoProposalCursor } from '../../../server/utils/dao/pagination'

const store = vi.hoisted(() => ({ rows: [] as Record<string, any>[], reads: [] as { table: string; limit: number }[], user: null as string | null }))
vi.mock('~~/server/utils/requestUser', async () => (await import('../requestUserMock')).withRequireUserId({ requestUserId: async () => store.user }))
vi.mock('~~/server/utils/dao/settings', () => ({ requireDao: () => ({ enabled: true }) }))
vi.mock('~~/server/utils/dao/views', () => ({
  profiles: async () => new Map(), namesOf: () => new Map(),
  recentVotes: async () => [], latestVoters: () => new Map(), faceOf: () => ({}),
  proposalView: (row: Record<string, any>) => ({ id: row.id, title: row.title, state: row.state })
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({
  from(table: string) {
    const predicates: ((row: Record<string, any>) => boolean)[] = []
    const orders: { key: string; ascending: boolean }[] = []
    let limit = Infinity
    const q = {
      select() { return q },
      neq(key: string, value: unknown) { predicates.push(row => row[key] !== value); return q },
      eq(key: string, value: unknown) { predicates.push(row => row[key] === value); return q },
      in(key: string, values: unknown[]) { predicates.push(row => values.includes(row[key])); return q },
      order(key: string, options: { ascending: boolean }) { orders.push({ key, ascending: options.ascending }); return q },
      limit(value: number) { limit = value; return q },
      or(value: string) {
        const match = /^created_at\.lt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.lt\.([^)]+)\)$/.exec(value)
        if (!match || match[1] !== match[2]) throw new Error('Unexpected keyset predicate')
        predicates.push(row => row.created_at < match[1]! || (row.created_at === match[1] && row.id < match[3]!))
        return q
      },
      then(resolve: (value: unknown) => unknown) {
        store.reads.push({ table, limit })
        const rows = (table === 'dao_proposals' ? store.rows : []).filter(row => predicates.every(test => test(row)))
        rows.sort((a, b) => {
          for (const order of orders) {
            const cmp = a[order.key] < b[order.key] ? -1 : a[order.key] > b[order.key] ? 1 : 0
            if (cmp) return order.ascending ? cmp : -cmp
          }
          return 0
        })
        return Promise.resolve({ data: rows.slice(0, limit), error: null }).then(resolve)
      }
    }
    return q
  }
}) }))

let route: (event: unknown) => Promise<any>
beforeAll(async () => {
  Object.assign(globalThis, { defineEventHandler, createError, getQuery: (event: { query: object }) => event.query, setResponseHeader: vi.fn() })
  route = (await import('~~/server/api/dao/proposals/index.get')).default as unknown as typeof route
})
beforeEach(() => { store.rows = []; store.reads = []; store.user = null })
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = (n: number, state = 'voting', author = 'owner') => ({ id: id(n), state, author_id: author, title: `Proposal ${n}`, created_at: '2026-11-15T12:00:00.123456+00:00' })

describe('DAO proposal pagination', () => {
  it('keeps the original web response as an array and omits drafts', async () => {
    store.rows = [row(1), row(2, 'draft')]
    const answer = await route({ query: { filter: 'all' } })
    expect(answer).toEqual([{ id: id(1), state: 'voting', title: 'Proposal 1', myChoice: null, voters: [] }])
    expect(store.reads[0]?.limit).toBe(40)
  })
  it('pages tied timestamps by UUID without duplicates after a newer insert', async () => {
    store.rows = [row(1), row(2), row(3), row(4, 'draft')]
    const first = await route({ query: { page: '1', filter: 'all', limit: '2' } })
    expect(first.proposals.map((p: any) => p.id)).toEqual([id(3), id(2)])
    expect(decodeDaoProposalCursor(first.nextCursor)).toEqual({ id: id(2), at: row(2).created_at })
    store.rows.push({ ...row(5), created_at: '2026-11-16T00:00:00Z' })
    const second = await route({ query: { page: '1', filter: 'all', limit: '2', cursor: first.nextCursor } })
    expect(second.proposals.map((p: any) => p.id)).toEqual([id(1)])
    expect(second.nextCursor).toBeNull()
    expect(store.reads.filter(r => r.table === 'dao_proposals').map(r => r.limit)).toEqual([3, 3])
  })
  it('keeps status and caller filters on every page and never exposes drafts', async () => {
    store.rows = [row(1), row(2, 'completed'), row(3, 'draft'), row(4, 'voting', 'other')]
    const closed = await route({ query: { page: '1', filter: 'closed' } })
    expect(closed.proposals.map((p: any) => p.id)).toEqual([id(2)])
    store.user = 'owner'
    const mine = await route({ query: { page: '1', filter: 'mine' } })
    expect(mine.proposals.map((p: any) => p.id)).toEqual([id(2), id(1)])
  })
  it('returns an empty private page to a signed-out caller without scanning proposals', async () => {
    store.rows = [row(1)]
    expect(await route({ query: { page: '1', filter: 'mine' } })).toEqual({ proposals: [], nextCursor: null })
    expect(store.reads).toHaveLength(0)
  })
  it('rejects malformed or injectable cursors and unknown paginated filters before reading', async () => {
    const malicious = btoa(JSON.stringify({ id: id(1), at: '2026-11-15T00:00:00Z),state.eq.draft' })).replace(/=/g, '')
    for (const cursor of ['not-a-cursor', malicious, 'x'.repeat(400)]) {
      await expect(route({ query: { page: '1', cursor } })).rejects.toMatchObject({ statusCode: 400 })
    }
    await expect(route({ query: { page: '1', filter: 'draft' } })).rejects.toMatchObject({ statusCode: 400 })
    expect(store.reads).toHaveLength(0)
  })
  it('caps a page at 100 plus one lookahead row', async () => {
    await route({ query: { page: '1', limit: '9999' } })
    expect(store.reads[0]?.limit).toBe(101)
  })
  it('preserves sub-millisecond cursor precision and rejects invalid identifiers', () => {
    const encoded = encodeDaoProposalCursor(row(1))
    expect(decodeDaoProposalCursor(encoded)?.at).toBe('2026-11-15T12:00:00.123456+00:00')
    expect(() => decodeDaoProposalCursor(btoa(JSON.stringify({ at: row(1).created_at, id: '../draft' })).replace(/=/g, ''))).toThrow()
  })
})
