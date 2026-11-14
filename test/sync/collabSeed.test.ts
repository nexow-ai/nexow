// @vitest-environment node
//
// Going live must carry the screen INTO the session.
//
// A new session's projection is empty. Before the seed existed, going live
// re-bound the owner's screen to that empty projection and every widget on it
// vanished — for the owner, and for everyone they invited. Pinned here:
//
//   * the seed copies exactly the collections the widget store ROUTES to a
//     session, for exactly the widgets on the screen — never links, never a
//     widget from another screen;
//   * heads land after the docs they point at, docs before geometry;
//   * it fails CLOSED: an error anywhere means "do not join", and a lost layout
//     CAS (a row already there) is a failure, never an overwrite;
//   * the owner's mirror no longer re-uploads docs the account already holds.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { __resetDocCache, cacheGet, cacheSet } from '~/sync/cache'
import { __resetOutbox, pendingWrites } from '~/sync/outbox'
import { setSyncSession } from '~/sync/session'
import { collabSeedBatches, collabSeedDocs, seedCollabSession } from '~/sync/collabSeed'
import { collabReplaceAll, __resetCollabCache } from '~/sync/collabCache'
import { setCollabMembership, __resetCollabReplicator } from '~/sync/collabReplicator'
import { mirrorCollabSession } from '~/sync/collabMirror'
import { COLLAB_BATCH_MAX } from '~/sync/collabTypes'
import { widgetChildId } from '~/sync/docTypes'
import type { Dashboard } from '~/widgets/dashboards/types'

const SESSION = 'sess-1'

const box = (id: string) => ({ id, fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: id })

function screen(...ids: string[]): Dashboard {
  return { id: 'screen-1', name: 'Trading', widgets: ids.map(box), zoom: 1.25 }
}

/** A widget as the account cache holds it: head, versions, chat, data, state,
 *  thumbnail — and a link touching it, which must NOT travel. */
function putWidget(id: string) {
  cacheSet('widget', id, { widgetId: id, activeVersionId: 'v1' })
  cacheSet('widget-version', widgetChildId(id, 'v1'), { id: 'v1', code: `// ${id}` })
  cacheSet('widget-chat', widgetChildId(id, 'm1'), { id: 'm1', role: 'user', content: 'hi' })
  cacheSet('widget-data', widgetChildId(id, 'todo'), { widgetId: id, key: 'todo', value: 1 })
  cacheSet('state', id, { widgetId: id, state: { n: 1 } })
  cacheSet('thumbnail', id, { id, dataUrl: 'data:image/jpeg;base64,AA' })
  cacheSet('link', `link-${id}`, { id: `link-${id}`, sourceWidgetId: id, targetWidgetId: 'x' })
}

/** A client whose two RPCs record their calls and answer as configured. */
function fakeClient(opts: { failDocs?: boolean; won?: boolean; layoutError?: boolean } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args })
    if (fn === 'collab_docs_put') {
      return opts.failDocs ? { data: null, error: { message: 'docTooLarge' } } : { data: 1, error: null }
    }
    if (opts.layoutError) return { data: null, error: { message: 'notAMember' } }
    return { data: [{ layout: args.p_layout, rev: 1, origin: 'o', won: opts.won ?? true }], error: null }
  })
  return { client: { rpc } as unknown as SupabaseClient, calls }
}

beforeEach(() => {
  __resetDocCache()
  __resetOutbox()
  __resetCollabCache()
  __resetCollabReplicator()
})

describe('collabSeedDocs', () => {
  it("copies every routed collection of each widget on the screen, and nothing else", () => {
    putWidget('a')
    putWidget('b')
    putWidget('elsewhere')

    const docs = collabSeedDocs(['a', 'b'])
    const keys = docs.map((d) => `${d.collection} ${d.docId}`)

    for (const id of ['a', 'b']) {
      expect(keys).toContain(`widget ${id}`)
      expect(keys).toContain(`widget-version ${widgetChildId(id, 'v1')}`)
      expect(keys).toContain(`widget-chat ${widgetChildId(id, 'm1')}`)
      expect(keys).toContain(`widget-data ${widgetChildId(id, 'todo')}`)
      expect(keys).toContain(`state ${id}`)
      expect(keys).toContain(`thumbnail ${id}`)
    }
    // Another screen's widget is not this session's business.
    expect(keys.some((k) => k.includes('elsewhere'))).toBe(false)
    // Links never route to a session; a projected copy would be stale, and the
    // owner's mirror would copy it back over a live edit.
    expect(docs.some((d) => d.collection === 'link')).toBe(false)
  })

  it('puts every head after the docs it points at', () => {
    putWidget('a')
    putWidget('b')
    const docs = collabSeedDocs(['a', 'b'])
    const firstHead = docs.findIndex((d) => d.collection === 'widget')
    expect(firstHead).toBeGreaterThan(0)
    expect(docs.slice(firstHead).every((d) => d.collection === 'widget')).toBe(true)
  })

  it('skips a box with no records instead of inventing any', () => {
    expect(collabSeedDocs(['ghost'])).toEqual([])
  })
})

describe('collabSeedBatches', () => {
  it('caps rows per call at the RPC limit, keeping order', () => {
    const docs = Array.from({ length: COLLAB_BATCH_MAX * 2 + 3 }, (_, i) => ({
      collection: 'state' as const,
      docId: `w${i}`,
      data: { i }
    }))
    const batches = collabSeedBatches(docs)
    expect(batches.map((b) => b.length)).toEqual([COLLAB_BATCH_MAX, COLLAB_BATCH_MAX, 3])
    expect(batches.flat()).toEqual(docs)
  })

  it('splits on payload size, and still sends a single oversized doc on its own', () => {
    const big = { collection: 'widget-version' as const, docId: 'a:v1', data: { code: 'x'.repeat(200) } }
    const small = { collection: 'state' as const, docId: 'a', data: { n: 1 } }
    const batches = collabSeedBatches([small, big, small], 100)
    expect(batches).toEqual([[small], [big], [small]])
  })
})

describe('seedCollabSession', () => {
  it('writes the docs, then the geometry as the first row (expected rev 0)', async () => {
    putWidget('a')
    const { client, calls } = fakeClient()

    expect(await seedCollabSession(client, SESSION, screen('a'))).toBe(true)

    expect(calls.map((c) => c.fn)).toEqual(['collab_docs_put', 'push_collab_layout'])
    const rows = calls[0]!.args.p_rows as { collection: string; docId: string; deleted: boolean }[]
    expect(rows).toHaveLength(6)
    expect(rows.every((r) => r.deleted === false)).toBe(true)

    const layout = calls[1]!.args
    expect(layout.p_session).toBe(SESSION)
    expect(layout.p_expected_rev).toBe(0)
    // The widgets travel — this is the whole fix.
    expect((layout.p_layout as Dashboard).widgets.map((w) => w.id)).toEqual(['a'])
    // Zoom is how close each person sits, not layout.
    expect(layout.p_layout).not.toHaveProperty('zoom')
  })

  it('fails closed and writes no geometry when a doc batch is refused', async () => {
    putWidget('a')
    const { client, calls } = fakeClient({ failDocs: true })
    expect(await seedCollabSession(client, SESSION, screen('a'))).toBe(false)
    expect(calls.map((c) => c.fn)).toEqual(['collab_docs_put'])
  })

  it('treats a lost layout CAS as failure — it never replaces an existing row', async () => {
    putWidget('a')
    expect(await seedCollabSession(fakeClient({ won: false }).client, SESSION, screen('a'))).toBe(false)
    expect(await seedCollabSession(fakeClient({ layoutError: true }).client, SESSION, screen('a'))).toBe(false)
  })

  it('seeds an empty screen with geometry only', async () => {
    const { client, calls } = fakeClient()
    expect(await seedCollabSession(client, SESSION, screen())).toBe(true)
    expect(calls.map((c) => c.fn)).toEqual(['push_collab_layout'])
  })
})

describe('owner mirror after a seed', () => {
  beforeEach(() => {
    setSyncSession(null as unknown as SupabaseClient, ref({ sub: 'owner-1' }))
    setCollabMembership({
      sessionId: SESSION,
      role: 'owner',
      allowEdit: true,
      status: 'live',
      ownerId: 'owner-1',
      owned: true
    })
  })

  it('does not re-upload docs the account already holds', () => {
    putWidget('a')
    // The projection as a fresh hydration delivers it: equal values, new objects.
    collabReplaceAll(SESSION, structuredClone(collabSeedDocs(['a'])))
    mirrorCollabSession(SESSION)
    expect(pendingWrites()).toBe(0)
  })

  it('still mirrors what changed during the session', () => {
    putWidget('a')
    const docs = structuredClone(collabSeedDocs(['a']))
    const state = docs.find((d) => d.collection === 'state')!
    state.data = { widgetId: 'a', state: { n: 2 } }
    collabReplaceAll(SESSION, docs)

    mirrorCollabSession(SESSION)

    expect(pendingWrites()).toBe(1)
    expect(cacheGet('state', 'a')).toEqual({ widgetId: 'a', state: { n: 2 } })
  })
})
