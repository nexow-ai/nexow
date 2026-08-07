// The projection layer of a live shared screen: cache, routing, driver.
//
// These are the invariants that would destroy data rather than merely misbehave:
//
//   * PROJECTION DOCS NEVER ENTER THE ACCOUNT CACHE. `recoverOrphanWidgets`
//     enumerates the account cache and DELETES every record the current layout
//     doesn't list. If a guest's view of someone else's widgets were in there,
//     opening the Library would tombstone all of them and replicate that back to
//     the owner.
//   * THE ROUTE OUTLIVES THE TOMBSTONES. Unregistering a widget before its
//     deletes have flushed sends them to the ACCOUNT's store instead.
//   * A VIEWER'S WRITES DO NOTHING, and do it without throwing — the call sites
//     (sandbox bridge, codegen sweep, wake hooks) have no catch.
//   * TWO PEOPLE APPENDING TO ONE THREAD BOTH SURVIVE.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { cacheEntries } from '~/sync/cache'
import {
  collabEntries,
  collabGet,
  collabReplaceAll,
  collabWidgetIds,
  __resetCollabCache
} from '~/sync/collabCache'
import {
  collabProjectedWidgetIds,
  registerCollabWidget,
  setCollabRole,
  unregisterCollabWidget,
  widgetCollabId,
  widgetCollabWritable,
  __resetCollabRouting
} from '~/sync/collabRouting'
import {
  bindCollabOutbox,
  collabOutboxPending,
  enqueueCollabDoc,
  __resetCollabOutbox
} from '~/sync/collabOutbox'
import * as collabDb from '~/sync/collabDb'
import { widgetChildId } from '~/sync/docTypes'

const SESSION = 'sess-1'
const WIDGET = 'w-1'

/** Make this session writable and route one widget to it. */
function joinAsEditor(widgetId = WIDGET) {
  setCollabRole(SESSION, 'editor', true)
  registerCollabWidget(SESSION, widgetId)
}

beforeEach(() => {
  __resetCollabCache()
  __resetCollabRouting()
  __resetCollabOutbox()

  // A client whose rpc always succeeds; the queue mechanics are what is under test.
  bindCollabOutbox(
    { rpc: vi.fn(async () => ({ data: 1, error: null })) } as never,
    () => widgetCollabWritable(WIDGET) || widgetCollabWritable('any')
  )
})

describe('collab cache isolation', () => {
  it('keeps projection docs out of the account cache', () => {
    collabReplaceAll(SESSION, [
      { collection: 'widget', docId: WIDGET, data: { widgetId: WIDGET, versions: [], activeVersionId: null } }
    ])
    expect(collabGet(SESSION, 'widget', WIDGET)).toBeTruthy()
    // THE invariant: the destructive orphan sweep reads the account cache, so a
    // shared widget must be invisible to it.
    expect(cacheEntries('widget')).toEqual([])
  })

  it('applies a tombstone as a removal, not as a stored null', () => {
    collabReplaceAll(SESSION, [{ collection: 'widget', docId: WIDGET, data: { widgetId: WIDGET } }])
    collabReplaceAll(SESSION, [{ collection: 'widget', docId: WIDGET, data: null, deleted: true }])
    // Every reader treats absence as gone; a stored null would need special-casing
    // in each of them.
    expect(collabGet(SESSION, 'widget', WIDGET)).toBeUndefined()
    expect(collabWidgetIds(SESSION)).toEqual([])
  })
})

describe('collab routing', () => {
  it('routes a registered widget and leaves everything else alone', () => {
    joinAsEditor()
    expect(widgetCollabId(WIDGET)).toBe(SESSION)
    expect(widgetCollabId('someone-elses')).toBeNull()
  })

  it('reports every projected widget, so the orphan sweep can spare them', () => {
    joinAsEditor('a')
    registerCollabWidget(SESSION, 'b')
    expect(collabProjectedWidgetIds()).toEqual(new Set(['a', 'b']))
  })

  it('applies a role change to every widget the session already owns', () => {
    joinAsEditor('a')
    registerCollabWidget(SESSION, 'b')
    expect(widgetCollabWritable('a')).toBe(true)
    // Demotion has to reach widgets registered BEFORE it, or a viewer keeps
    // writing to boxes that were on screen when their role changed.
    setCollabRole(SESSION, 'viewer', false)
    expect(widgetCollabWritable('a')).toBe(false)
    expect(widgetCollabWritable('b')).toBe(false)
  })

  it('gives a widget registered AFTER a demotion the current standing', () => {
    setCollabRole(SESSION, 'viewer', false)
    registerCollabWidget(SESSION, 'late')
    expect(widgetCollabWritable('late')).toBe(false)
  })

  it('stops routing one widget without disturbing its siblings', () => {
    joinAsEditor('a')
    registerCollabWidget(SESSION, 'b')
    unregisterCollabWidget('a')
    expect(widgetCollabId('a')).toBeNull()
    expect(widgetCollabId('b')).toBe(SESSION)
  })
})

describe('collab outbox', () => {
  it('applies a write optimistically before it is sent', () => {
    joinAsEditor()
    enqueueCollabDoc(SESSION, 'state', WIDGET, { widgetId: WIDGET, state: { a: 1 } })
    // The person who changed it must see it now, not after a round trip.
    expect(collabGet(SESSION, 'state', WIDGET)).toEqual({ widgetId: WIDGET, state: { a: 1 } })
    expect(collabOutboxPending(SESSION)).toBe(1)
  })

  it('coalesces repeated writes to one doc into a single slot', () => {
    joinAsEditor()
    for (let i = 0; i < 20; i++) {
      enqueueCollabDoc(SESSION, 'state', WIDGET, { widgetId: WIDGET, state: { i } })
    }
    // A drag's worth of state writes is one row, not twenty.
    expect(collabOutboxPending(SESSION)).toBe(1)
  })

  it('refuses to queue anything for a session it may not write to', () => {
    setCollabRole(SESSION, 'viewer', false)
    registerCollabWidget(SESSION, WIDGET)
    enqueueCollabDoc(SESSION, 'state', WIDGET, { widgetId: WIDGET, state: { a: 1 } })
    expect(collabOutboxPending(SESSION)).toBe(0)
  })
})

describe('collab driver', () => {
  it('assembles a widget from head plus child docs', async () => {
    joinAsEditor()
    collabReplaceAll(SESSION, [
      { collection: 'widget', docId: WIDGET, data: { widgetId: WIDGET, versions: [], activeVersionId: 'v1' } },
      {
        collection: 'widget-version',
        docId: widgetChildId(WIDGET, 'v1'),
        data: { widgetId: WIDGET, version: { id: 'v1', prompt: 'p', code: 'CODE', createdAt: 1 } }
      }
    ])
    const rec = await collabDb.getWidgetRecord(SESSION, WIDGET)
    expect(rec?.versions).toHaveLength(1)
    expect((await collabDb.getActiveVersion(SESSION, WIDGET))?.code).toBe('CODE')
  })

  it('falls back to the newest version when the head has not caught up', async () => {
    // The head and the versions flush on different tiers, so a peer routinely
    // holds versions before the head that points at one. Without the fallback the
    // widget renders empty — indistinguishable from never built.
    joinAsEditor()
    collabReplaceAll(SESSION, [
      {
        collection: 'widget-version',
        docId: widgetChildId(WIDGET, 'v1'),
        data: { widgetId: WIDGET, version: { id: 'v1', prompt: 'p', code: 'CODE', createdAt: 1 } }
      }
    ])
    expect((await collabDb.getActiveVersion(SESSION, WIDGET))?.code).toBe('CODE')
  })

  it('keeps both collaborators\' turns when they append at once', async () => {
    joinAsEditor()
    await collabDb.setWidgetChat(SESSION, WIDGET, [{ id: 'm1', role: 'user', content: 'one' }])
    // A peer's turn lands in the projection while this tab still believes the
    // thread is [m1].
    collabReplaceAll(SESSION, [
      ...collabEntries(SESSION, 'widget-chat').map(([docId, data]) => ({
        collection: 'widget-chat' as const,
        docId,
        data
      })),
      {
        collection: 'widget-chat' as const,
        docId: widgetChildId(WIDGET, 'm2'),
        data: { widgetId: WIDGET, seq: 1, message: { id: 'm2', role: 'user', content: 'theirs' } }
      }
    ])
    // A MERGE (the default) must not tombstone the turn this tab never saw.
    await collabDb.setWidgetChat(SESSION, WIDGET, [
      { id: 'm1', role: 'user', content: 'one' },
      { id: 'm3', role: 'user', content: 'mine' }
    ])
    const rec = await collabDb.getWidgetRecord(SESSION, WIDGET)
    const ids = (rec?.chat ?? []).map((m) => m.id)
    expect(ids).toContain('m2')
    expect(ids).toContain('m3')
  })

  it('drops a malformed message rather than storing it', async () => {
    // The same whitelist both other backends use — a shared screen must not be
    // the one place in-flight transients become durable.
    joinAsEditor()
    await collabDb.setWidgetChat(SESSION, WIDGET, [
      { id: 'ok', role: 'user', content: 'hi', pending: true } as never,
      { id: 'bad', role: 'user' } as never
    ])
    const rec = await collabDb.getWidgetRecord(SESSION, WIDGET)
    expect((rec?.chat ?? []).map((m) => m.id)).toEqual(['ok'])
    expect(rec?.chat?.[0]).not.toHaveProperty('pending')
  })

  it('no-ops a viewer\'s write instead of throwing', async () => {
    setCollabRole(SESSION, 'viewer', false)
    registerCollabWidget(SESSION, WIDGET)
    // Must not throw: the sandbox bridge and the codegen sweep have no catch site.
    await expect(collabDb.setWidgetState(SESSION, WIDGET, { a: 1 })).resolves.toBeUndefined()
    expect(collabGet(SESSION, 'state', WIDGET)).toBeUndefined()
  })

  it('tombstones every child doc when a widget is deleted', async () => {
    joinAsEditor()
    collabReplaceAll(SESSION, [
      { collection: 'widget', docId: WIDGET, data: { widgetId: WIDGET, versions: [], activeVersionId: 'v1' } },
      {
        collection: 'widget-version',
        docId: widgetChildId(WIDGET, 'v1'),
        data: { widgetId: WIDGET, version: { id: 'v1', prompt: 'p', code: 'C', createdAt: 1 } }
      }
    ])
    await collabDb.deleteWidgetRecord(SESSION, WIDGET)
    // A deleted head alone would leave orphaned version rows that the next
    // assemble resurrects the widget from.
    expect(await collabDb.getWidgetRecord(SESSION, WIDGET)).toBeUndefined()
    expect(collabEntries(SESSION, 'widget-version')).toEqual([])
  })
})
