// @vitest-environment node
//
// Forgetting the cloud browsers of deleted widgets (docs:purge, job 5). It DELETES
// Browserbase contexts — someone's saved sign-ins — so what is pinned is the evidence it
// demands: a widget head that has been a TOMBSTONE for a week. An absent head proves
// nothing (a privacy-mode account keeps its widgets on the device), a fresh tombstone may
// still be undone, and a context Browserbase would not delete keeps its row for tomorrow.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { FORGET_BROWSER_AFTER_MS, forgetDeletedWidgetBrowsers } from '~~/server/utils/webBrowserMemory'

vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({}) }))

type Row = Record<string, unknown>
const NOW = Date.parse('2026-11-14T12:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString()

/** A just-enough PostgREST over arrays: select / eq / lt / in / order / limit / delete. */
function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = []
      let limit = Infinity
      let deleting = false
      const rows = () => (tables[table] ??= [])
      const run = () => {
        const hit = rows().filter((r) => filters.every((f) => f(r)))
        if (deleting) {
          tables[table] = rows().filter((r) => !hit.includes(r))
          return { data: null, error: null }
        }
        return { data: hit.slice(0, limit), error: null }
      }
      const q: any = {
        select: () => q,
        delete: () => { deleting = true; return q },
        eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q },
        lt: (k: string, v: string) => { filters.push((r) => String(r[k]) < v); return q },
        in: (k: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[k])); return q },
        order: () => q,
        limit: (n: number) => { limit = n; return q },
        then: (resolve: (v: unknown) => void) => resolve(run())
      }
      return q
    }
  }
}

const session = (widget: string, over: Row = {}): Row => ({
  user_id: 'u1', widget_id: widget, scope: 'platform', context_id: `ctx-${widget}-0001`, updated_at: daysAgo(10), ...over
})
const head = (widget: string, over: Row = {}): Row => ({
  user_id: 'u1', collection: 'widget', doc_id: widget, deleted: true, updated_at: daysAgo(9), ...over
})

function stubBrowserbase(status = 204) {
  const deleted: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') deleted.push(url.split('/').pop()!)
    return new Response(null, { status })
  }))
  return deleted
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('forgetDeletedWidgetBrowsers', () => {
  it('deletes the context and the row of a widget deleted over a week ago', async () => {
    const tables = { web_browser_sessions: [session('w1')], user_docs: [head('w1')] }
    const deleted = stubBrowserbase()
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW })

    expect(summary).toEqual({ checked: 1, forgotten: 1, contextsDeleted: 1, retried: 0 })
    expect(deleted).toEqual(['ctx-w1-0001'])
    expect(tables.web_browser_sessions).toEqual([])
  })

  it('leaves a widget that still exists, or whose head is simply absent', async () => {
    const tables = {
      web_browser_sessions: [session('alive'), session('local-only')],
      user_docs: [head('alive', { deleted: false })]
    }
    const deleted = stubBrowserbase()
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW })

    expect(summary.forgotten).toBe(0)
    expect(deleted).toEqual([])
    expect(tables.web_browser_sessions).toHaveLength(2)
  })

  it('waits out the undo window on a fresh tombstone, and on a browser used this week', async () => {
    const tables = {
      web_browser_sessions: [session('fresh-tomb'), session('used-recently', { updated_at: daysAgo(2) })],
      user_docs: [head('fresh-tomb', { updated_at: daysAgo(3) }), head('used-recently')]
    }
    stubBrowserbase()
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW })
    expect(summary).toMatchObject({ checked: 1, forgotten: 0 })
    expect(tables.web_browser_sessions).toHaveLength(2)
    expect(FORGET_BROWSER_AFTER_MS).toBe(7 * 24 * 60 * 60 * 1000)
  })

  it('never reads another account\'s tombstone as evidence', async () => {
    const tables = { web_browser_sessions: [session('w1')], user_docs: [head('w1', { user_id: 'someone-else' })] }
    stubBrowserbase()
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW })
    expect(summary.forgotten).toBe(0)
  })

  it('keeps the row for tomorrow when Browserbase will not delete the context', async () => {
    const tables = { web_browser_sessions: [session('w1')], user_docs: [head('w1')] }
    stubBrowserbase(500)
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW })
    expect(summary).toMatchObject({ forgotten: 0, retried: 1 })
    expect(tables.web_browser_sessions).toHaveLength(1)
  })

  it('treats a context Browserbase no longer has as deleted', async () => {
    const tables = { web_browser_sessions: [session('w1')], user_docs: [head('w1')] }
    stubBrowserbase(404)
    await expect(forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW }))
      .resolves.toMatchObject({ forgotten: 1, contextsDeleted: 1 })
  })

  it('drops the row of a context made with the user\'s own key, without calling Browserbase', async () => {
    const tables = { web_browser_sessions: [session('w1', { scope: 'own' })], user_docs: [head('w1')] }
    const deleted = stubBrowserbase()
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: 'bb', now: NOW })
    expect(summary).toEqual({ checked: 1, forgotten: 1, contextsDeleted: 0, retried: 0 })
    expect(deleted).toEqual([])
  })

  it('without a platform key, deletes nothing at Browserbase and keeps the platform rows', async () => {
    const tables = { web_browser_sessions: [session('w1')], user_docs: [head('w1')] }
    const deleted = stubBrowserbase()
    const summary = await forgetDeletedWidgetBrowsers({ db: fakeDb(tables) as never, apiKey: '', now: NOW })
    expect(summary).toMatchObject({ forgotten: 0, retried: 1 })
    expect(deleted).toEqual([])
  })

  it('reports a missing table instead of throwing', async () => {
    const db = { from: () => ({ select: () => ({ lt: () => ({ order: () => ({ limit: async () => ({ data: null, error: { message: "Could not find the table 'public.web_browser_sessions'" } }) }) }) }) }) }
    await expect(forgetDeletedWidgetBrowsers({ db: db as never, apiKey: 'bb', now: NOW }))
      .resolves.toMatchObject({ forgotten: 0, error: expect.stringMatching(/web_browser_sessions/) })
  })
})
