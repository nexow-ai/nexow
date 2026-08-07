// @vitest-environment nuxt
//
// The replicator's remote-apply path: applyRemoteRows() taking pulled DocRows into
// the cache, the localStorage mirrors, and the app's existing invalidation surfaces —
//
//   * widget/library/group/link rows → emitStoreChangeLocally pings (same-tab: each
//     tab converges through its OWN feed, so nothing is posted cross-tab);
//   * rows shadowed by a pending local write are skipped, watermark still advances;
//   * tombstones remove from the cache;
//   * settings rows rewrite the localStorage mirror + hit the registered applier;
//   * workspaces/screen rows rewrite the mirror + hand the adopter the assembled blob;
//   * other collections fan out through registerCollectionApplier.
//
// A FakeBroadcastChannel is stubbed in (the crossTab.test.ts pattern): happy-dom's
// BroadcastChannel registry is process-global, so channels leaked by earlier files
// would otherwise interfere with the channel onStoreChange opens. The assertions here
// ride the SAME-TAB delivery path (emitStoreChangeLocally), which needs no BC at all —
// the fake just keeps the environment hermetic.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DocCollection, DocRow } from '~/sync/docTypes'
import { TREE_DOC_ID } from '~/sync/docTypes'
import {
  applyRemoteRows,
  registerCollectionApplier,
  registerSettingsApplier,
  registerWorkspacesAdopter,
  __resetReplicator
} from '~/sync/replicator'
import { cacheGet, watermark, __resetDocCache } from '~/sync/cache'
import { enqueueDoc, hasPendingWrite, __resetOutbox } from '~/sync/outbox'
import { setSyncSession } from '~/sync/session'
import { setStorageMode } from '~/sync/mode'
import { WORKSPACES_KEY, __resetLocalMirror } from '~/sync/localMirror'
import { onStoreChange, __resetCrossTabChannel } from '~/utils/persistence/crossTab'

// Minimal spec-correct BroadcastChannel (see crossTab.test.ts for why the
// environment's own implementation can't be trusted under the full suite).
class FakeBroadcastChannel {
  static groups = new Map<string, Set<FakeBroadcastChannel>>()
  name: string
  private listeners = new Set<(e: MessageEvent) => void>()
  constructor(name: string) {
    this.name = name
    let g = FakeBroadcastChannel.groups.get(name)
    if (!g) FakeBroadcastChannel.groups.set(name, (g = new Set()))
    g.add(this)
  }
  postMessage(data: unknown) {
    for (const peer of FakeBroadcastChannel.groups.get(this.name) ?? []) {
      if (peer === this) continue
      const e = { data } as MessageEvent
      for (const l of peer.listeners) l(e)
    }
  }
  addEventListener(_type: 'message', cb: (e: MessageEvent) => void) {
    this.listeners.add(cb)
  }
  removeEventListener(_type: 'message', cb: (e: MessageEvent) => void) {
    this.listeners.delete(cb)
  }
  close() {
    FakeBroadcastChannel.groups.get(this.name)?.delete(this)
    this.listeners.clear()
  }
}

/** Server-clock ISO stamps, ordered by `n`. */
const iso = (n: number) => `2026-07-14T10:00:00.${String(n).padStart(3, '0')}Z`

function row(
  collection: DocCollection,
  docId: string,
  data: unknown,
  opts: { deleted?: boolean; updatedAt?: string } = {}
): DocRow {
  return {
    collection,
    docId,
    data,
    deleted: opts.deleted ?? false,
    origin: 'peerdev1:remote',
    updatedAt: opts.updatedAt ?? iso(1)
  }
}

const user = ref<{ sub?: string; id?: string } | null>(null)

describe('applyRemoteRows', () => {
  beforeEach(() => {
    FakeBroadcastChannel.groups.clear()
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
    __resetCrossTabChannel()
    __resetReplicator()
    __resetDocCache()
    __resetOutbox()
    __resetLocalMirror()
    localStorage.clear()
    user.value = { sub: 'u-replicator' }
    setSyncSession(null as unknown as SupabaseClient, user)
    setStorageMode('cloud')
  })

  afterEach(() => {
    setStorageMode('local')
    __resetReplicator()
    __resetDocCache()
    __resetOutbox()
    __resetLocalMirror()
    __resetCrossTabChannel()
    localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('applies widget rows to the cache and pings the widgets store per id', () => {
    const pings: (string | undefined)[] = []
    const off = onStoreChange('widgets', (id) => pings.push(id))
    const recA = { widgetId: 'w1', versions: [], activeVersionId: null }
    const recB = { widgetId: 'w2', versions: [], activeVersionId: null }

    applyRemoteRows([
      row('widget', 'w1', recA, { updatedAt: iso(1) }),
      row('widget', 'w2', recB, { updatedAt: iso(2) })
    ])

    expect(cacheGet('widget', 'w1')).toEqual(recA)
    expect(cacheGet('widget', 'w2')).toEqual(recB)
    // Per-id pings so the store reloads only the touched records.
    expect(pings).toEqual(['w1', 'w2'])
    expect(watermark()).toBe(iso(2))
    off()
  })

  it('pings collection-level stores once per batch (library)', () => {
    const cb = vi.fn()
    const off = onStoreChange('library', cb)

    applyRemoteRows([
      row('library', 'l1', { id: 'l1', title: 'A' }, { updatedAt: iso(1) }),
      row('library', 'l2', { id: 'l2', title: 'B' }, { updatedAt: iso(2) })
    ])

    expect(cb).toHaveBeenCalledTimes(1)
    expect(cb).toHaveBeenCalledWith(undefined)
    off()
  })

  it('skips rows shadowed by a pending local write but still advances the watermark', () => {
    const cb = vi.fn()
    const off = onStoreChange('widgets', cb)

    const local = { widgetId: 'w9', versions: [], activeVersionId: 'local-edit' }
    enqueueDoc('widget', 'w9', local)
    expect(hasPendingWrite('widget', 'w9')).toBe(true) // guard: the stub session took

    const remote = { widgetId: 'w9', versions: [], activeVersionId: 'remote-echo' }
    applyRemoteRows([row('widget', 'w9', remote, { updatedAt: iso(7) })])

    // The pending local edit wins (it flushes over the remote row anyway)…
    expect(cacheGet('widget', 'w9')).toEqual(local)
    expect(cb).not.toHaveBeenCalled()
    // …but the watermark advances so the delta pull doesn't refetch forever.
    expect(watermark()).toBe(iso(7))
    off()
  })

  it('a tombstone removes the doc from the cache and still pings', () => {
    applyRemoteRows([row('widget', 'w3', { widgetId: 'w3', versions: [] }, { updatedAt: iso(1) })])
    expect(cacheGet('widget', 'w3')).toBeDefined()

    const cb = vi.fn()
    const off = onStoreChange('widgets', cb)
    applyRemoteRows([row('widget', 'w3', null, { deleted: true, updatedAt: iso(2) })])

    expect(cacheGet('widget', 'w3')).toBeUndefined()
    expect(cb).toHaveBeenCalledWith('w3') // the store must reload (and drop) it
    expect(watermark()).toBe(iso(2))
    off()
  })

  it('settings rows rewrite the localStorage mirror and hit the registered applier', () => {
    const applied: string[][] = []
    registerSettingsApplier((keys) => applied.push([...keys]))

    applyRemoteRows([row('settings', 'nexow-locale', { v: 'es' }, { updatedAt: iso(1) })])
    expect(localStorage.getItem('nexow-locale')).toBe('es')
    expect(applied).toEqual([['nexow-locale']])

    // A settings tombstone clears the mirrored key and still reports it, so the
    // targeted reloader can fall back to its default.
    applyRemoteRows([row('settings', 'nexow-locale', null, { deleted: true, updatedAt: iso(2) })])
    expect(localStorage.getItem('nexow-locale')).toBeNull()
    expect(applied).toEqual([['nexow-locale'], ['nexow-locale']])
  })

  // LEGACY collections. Since the workspace_layouts cutover, public.workspace_layouts is
  // the authoritative layout home; 'workspaces'/'screen' rows are pre-cutover data, still
  // WRITTEN today by the first-boot legacy migration (shred.bundleToDocs) and by
  // privacy-mode deactivation. They SEED an absent warm-boot mirror — which is what
  // startLayoutSync seeds a missing cloud row from — but they must NEVER overwrite an
  // existing one, and never be adopted into the live canvas: the legacy assembly is
  // frozen at cutover time, and either path fed that ancient tree into useDashboards,
  // which then pushed it straight into the authoritative row and reset the layout
  // ACCOUNT-WIDE (deleted widgets resurrecting on every boot).
  it('workspaces/screen rows seed an absent mirror, never overwrite, never adopt', () => {
    const blobs: unknown[] = []
    registerWorkspacesAdopter((blob) => blobs.push(blob))

    const tree = { schemaVersion: 3, workspaces: [{ id: 'ws1', name: 'Main', dashboardIds: ['d1'] }] }
    const screen = { id: 'd1', name: 'Screen 1', widgets: [] }
    applyRemoteRows([
      row('workspaces', TREE_DOC_ID, tree, { updatedAt: iso(1) }),
      row('screen', 'd1', screen, { updatedAt: iso(2) })
    ])

    const expected = {
      schemaVersion: 3,
      workspaces: [{ id: 'ws1', name: 'Main', dashboards: [screen] }]
    }
    // The mirror backs the synchronous boot path and the layoutSync seed.
    expect(JSON.parse(localStorage.getItem(WORKSPACES_KEY)!)).toEqual(expected)
    // The canvas is left alone — adoption now comes only from workspace_layouts.
    expect(blobs).toEqual([])

    // A later legacy change must NOT touch the now-existing mirror: post-cutover the
    // authoritative home (layoutSync.cacheLocally) owns this key, and rewriting it
    // from the frozen legacy rows is what handed every fresh boot an ancient tree.
    applyRemoteRows([row('screen', 'd1', { ...screen, name: 'Renamed' }, { updatedAt: iso(3) })])
    const mirrored = JSON.parse(localStorage.getItem(WORKSPACES_KEY)!) as {
      workspaces: { dashboards: { name: string }[] }[]
    }
    expect(mirrored.workspaces[0]!.dashboards[0]!.name).toBe('Screen 1')
    expect(blobs).toEqual([])
  })

  // Regression: this branch used to `removeItem` the mirror key. Post-cutover NOTHING
  // writes the legacy collections for a normal account, so assembling returned null on
  // EVERY cloud boot and this deleted the key useDashboards reads at boot and layoutSync
  // seeds from. On the happy path adoptRemote rewrote it moments later and hid the damage;
  // when the workspace_layouts fetch failed, the device had no layout anywhere, booted an
  // empty canvas, and pushed that over the real cloud layout. "Legacy docs have nothing to
  // say" is not "this user has no layout", so it must be a no-op.
  it('layout rows without a tree doc leave the warm-boot mirror intact', () => {
    localStorage.setItem(WORKSPACES_KEY, '{"stale":true}')
    const adopter = vi.fn()
    registerWorkspacesAdopter(adopter)

    // A screen doc arriving before any tree doc (fresh account mid-hydration).
    applyRemoteRows([row('screen', 'd9', { id: 'd9', name: 'Orphan', widgets: [] }, { updatedAt: iso(1) })])

    expect(adopter).not.toHaveBeenCalled()
    expect(localStorage.getItem(WORKSPACES_KEY)).toBe('{"stale":true}')
    expect(cacheGet('screen', 'd9')).toBeDefined() // the doc itself still landed
  })

  // The skew-overlap delta pull re-reads recent rows (including this tab's own
  // flushed writes). A row structurally identical to the cached doc must only
  // advance the watermark — re-pinging stores would churn reloads and re-arm the
  // settings persist watchers whose echo the mirror then has to break.
  it('a row identical to the cached doc advances the watermark without pinging', () => {
    const rec = { widgetId: 'w-same', versions: [], activeVersionId: 'v1' }
    applyRemoteRows([row('widget', 'w-same', rec, { updatedAt: iso(1) })])

    const pings: (string | undefined)[] = []
    const off = onStoreChange('widgets', (id) => pings.push(id))
    const applied: string[][] = []
    registerSettingsApplier((keys) => applied.push([...keys]))
    applyRemoteRows([
      // Same content, later timestamp — a skew-window re-read of our own write.
      row('widget', 'w-same', { widgetId: 'w-same', versions: [], activeVersionId: 'v1' }, { updatedAt: iso(9) })
    ])

    expect(pings).toEqual([])
    expect(watermark()).toBe(iso(9))

    // A tombstone for a doc the cache doesn't hold is equally a no-op.
    applyRemoteRows([row('widget', 'w-gone', null, { deleted: true, updatedAt: iso(11) })])
    expect(pings).toEqual([])
    expect(applied).toEqual([])
    expect(watermark()).toBe(iso(11))
    off()
  })

  it('fans other collections out through registerCollectionApplier (connection)', () => {
    const applied: string[][] = []
    registerCollectionApplier('connection', (ids) => applied.push([...ids]))

    applyRemoteRows([
      row('connection', 'c1', { id: 'c1', venueId: 'oanda' }, { updatedAt: iso(1) }),
      row('connection', 'c2', { id: 'c2', venueId: 'kraken' }, { updatedAt: iso(2) })
    ])

    expect(applied).toEqual([['c1', 'c2']])
    expect(cacheGet('connection', 'c1')).toEqual({ id: 'c1', venueId: 'oanda' })
    expect(cacheGet('connection', 'c2')).toEqual({ id: 'c2', venueId: 'kraken' })
  })

  // The 'widget' collection had NO applier registered anywhere in the app, so a remote
  // widget doc reached only the per-id ping — whose sole thread-adopting subscriber lived
  // in a component mounted only when the widget was ALREADY showing its chat. A
  // conversation or a finished background build arriving from another device was
  // therefore invisible until a full page reload. app/plugins/widget-applier.client.ts
  // registers the missing applier; this pins the dispatch it depends on.
  it('fans widget rows out through registerCollectionApplier so a remote thread can be adopted', () => {
    const applied: string[][] = []
    registerCollectionApplier('widget', (ids) => applied.push([...ids]))

    applyRemoteRows([
      row('widget', 'w1', { widgetId: 'w1', versions: [], activeVersionId: null, chat: [{ id: 'm1', role: 'user', content: 'hi' }] }, { updatedAt: iso(1) }),
      row('widget', 'w2', { widgetId: 'w2', versions: [], activeVersionId: null }, { updatedAt: iso(2) })
    ])

    expect(applied).toEqual([['w1', 'w2']])
  })
})
