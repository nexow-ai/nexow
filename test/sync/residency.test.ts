// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { cacheGet, cacheHas, cacheSet, __resetDocCache } from '~/sync/cache'
import { ensureResident, isResident, setLazyResidency, shouldApplyLazyRow, __setResidentBudget } from '~/sync/residency'
import { __resetOutbox } from '~/sync/outbox'

const USER = 'u1'
let table: { collection: string; doc_id: string; data: unknown; deleted: boolean }[] = []
let rpcCalls = 0
let failNext = 0

const client = {
  auth: {
    async getSession() {
      return { data: { session: { user: { id: USER }, expires_at: 9_999_999_999 } }, error: null }
    }
  },
  async rpc(fn: string, a: { p_collection: string; p_prefix: string; p_after?: string }) {
    rpcCalls++
    if (failNext > 0) { failNext--; return { data: null, error: { message: 'boom' } } }
    if (fn !== 'user_docs_by_prefix') return { data: null, error: { message: 'unknown' } }
    const rows = table
      .filter((r) => r.collection === a.p_collection && r.doc_id.startsWith(a.p_prefix) && !r.deleted && (a.p_after == null || r.doc_id > a.p_after))
      .sort((x, y) => (x.doc_id < y.doc_id ? -1 : 1))
    return { data: rows, error: null }
  }
}

beforeEach(() => {
  __resetDocCache()
  __resetOutbox()
  table = []
  rpcCalls = 0
  failNext = 0
  __setResidentBudget(48_000_000)
  setSyncSession(client as unknown as SupabaseClient, ref({ sub: USER }) as never)
  setLazyResidency(true)
})

describe('on-demand widget residency', () => {
  it('loads a widget once, from its own prefix only', async () => {
    table.push(
      { collection: 'widget-version', doc_id: 'w1:v1', data: { v: 1 }, deleted: false },
      { collection: 'widget-version', doc_id: 'w10:v1', data: { v: 10 }, deleted: false },
      { collection: 'widget-chat', doc_id: 'w1:m1', data: { m: 1 }, deleted: false }
    )
    await ensureResident('w1')
    expect(cacheGet('widget-version', 'w1:v1')).toEqual({ v: 1 })
    expect(cacheHas('widget-version', 'w10:v1')).toBe(false)
    expect(isResident('w1')).toBe(true)
    const calls = rpcCalls
    await ensureResident('w1')
    expect(rpcCalls).toBe(calls)
  })

  it('shares one load between concurrent callers', async () => {
    table.push({ collection: 'widget-version', doc_id: 'w1:v1', data: {}, deleted: false })
    await Promise.all([ensureResident('w1'), ensureResident('w1'), ensureResident('w1')])
    expect(rpcCalls).toBe(4) // once: 3 collections, and the one with a row ends on its empty page
  })

  it('fails loudly instead of leaving a half-loaded widget', async () => {
    table.push({ collection: 'widget-version', doc_id: 'w1:v1', data: {}, deleted: false })
    failNext = 99
    await expect(ensureResident('w1')).rejects.toThrow()
    expect(isResident('w1')).toBe(false)
    failNext = 0
    await ensureResident('w1')
    expect(isResident('w1')).toBe(true)
  })

  it('does not overwrite a doc the cache already holds (a newer local write)', async () => {
    table.push({ collection: 'widget-version', doc_id: 'w1:v1', data: { v: 'server' }, deleted: false })
    cacheSet('widget-version', 'w1:v1', { v: 'local' })
    await ensureResident('w1')
    expect(cacheGet('widget-version', 'w1:v1')).toEqual({ v: 'local' })
  })

  it('ignores live-feed rows of widgets that are not in memory', async () => {
    expect(shouldApplyLazyRow('widget-version', 'w9:v1', false)).toBe(false)
    expect(shouldApplyLazyRow('widget', 'w9', false)).toBe(true)
    table.push({ collection: 'widget-version', doc_id: 'w9:v1', data: {}, deleted: false })
    await ensureResident('w9')
    expect(shouldApplyLazyRow('widget-version', 'w9:v2', false)).toBe(true)
  })

  it('drops the least recently used widgets once over budget, but never the one in use', async () => {
    vi.useFakeTimers()
    try {
      __setResidentBudget(150)
      for (const id of ['a', 'b', 'c']) {
        table.push({ collection: 'widget-version', doc_id: `${id}:v1`, data: { pad: 'x'.repeat(100) }, deleted: false })
      }
      await ensureResident('a')
      vi.advanceTimersByTime(20_000)
      await ensureResident('b')
      vi.advanceTimersByTime(20_000)
      await ensureResident('c')
      expect(isResident('c')).toBe(true)
      expect(isResident('a')).toBe(false)
      expect(cacheHas('widget-version', 'a:v1')).toBe(false)
      // and an evicted widget simply loads again
      await ensureResident('a')
      expect(cacheHas('widget-version', 'a:v1')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is a no-op when residency is not lazy (privacy mode, other callers)', async () => {
    setLazyResidency(false)
    await ensureResident('w1')
    expect(rpcCalls).toBe(0)
  })
})
