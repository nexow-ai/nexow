// @vitest-environment happy-dom
// localMirror.ts — the Storage.prototype patch that makes every localStorage write
// replicate in cloud mode. Real happy-dom Storage, real outbox/cache modules; the
// Supabase client is a stub whose getSession never answers with a session, so the
// debounce timers can fire harmlessly (flush gates on liveUid and keeps the queue).
// Enqueues are observed via pendingWrites()/hasPendingWrite + the optimistic cache.
//
// HAPPY-DOM QUIRK: window.localStorage is a Proxy whose method calls arrive with
// `this` bound to the proxy's TARGET, so the patch's `this === window.localStorage`
// guard never matches on a plain `localStorage.setItem(...)` here (in a real browser
// `this` IS window.localStorage). The helpers below invoke the REAL patched
// prototype method with the browser-accurate `this` — same code path, same guard.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import {
  installLocalMirrorReplication,
  withMirrorSuppressed,
  withMirrorSuppressedAsync,
  WORKSPACES_KEY,
  __resetLocalMirror
} from '~/sync/localMirror'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { pendingWrites, hasPendingWrite, __resetOutbox } from '~/sync/outbox'
import { cacheGet, cacheHas, cacheSet, __resetDocCache } from '~/sync/cache'
import type { WorkspacesBlob, WorkspaceTreeDoc } from '~/sync/shred'
import { TREE_DOC_ID } from '~/sync/docTypes'

/** setItem through the patched prototype with a browser-accurate `this`. */
function set(storage: Storage, key: string, value: string): void {
  Storage.prototype.setItem.call(storage, key, value)
}

/** removeItem through the patched prototype with a browser-accurate `this`. */
function remove(storage: Storage, key: string): void {
  Storage.prototype.removeItem.call(storage, key)
}

const client = {
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    refreshSession: async () => ({ data: { session: null }, error: null })
  },
  from: () => ({ upsert: async () => ({ error: null }) })
} as unknown as SupabaseClient

const user: Ref<{ sub?: string } | null> = ref({ sub: 'user-mirror' })

function makeBlob(): WorkspacesBlob {
  const s1: Dashboard = {
    id: 's1',
    name: 'Main',
    widgets: [{ id: 'w1', fx: 0.1, fy: 0.1, fw: 0.4, fh: 0.4, title: 'One' }]
  }
  const s2: Dashboard = {
    id: 's2',
    name: 'Side',
    widgets: [{ id: 'w2', fx: 0.5, fy: 0.5, fw: 0.3, fh: 0.3, title: 'Two' }]
  }
  return { schemaVersion: 1, workspaces: [{ id: 'ws-1', name: 'Default', dashboards: [s1, s2] }] }
}

beforeEach(() => {
  installLocalMirrorReplication() // idempotent — first call patches Storage.prototype
  localStorage.clear() // clear() is unpatched; a raw wipe between cases
  user.value = { sub: 'user-mirror' }
  setSyncSession(client, user)
  setStorageMode('cloud')
})

afterEach(() => {
  setStorageMode('local')
  __resetLocalMirror()
  __resetOutbox()
  __resetDocCache()
})

describe('localMirror replication (cloud mode)', () => {
  it('setItem on a durable settings key enqueues a settings doc {v}', () => {
    set(window.localStorage, 'nexow-locale', 'es')

    expect(localStorage.getItem('nexow-locale')).toBe('es') // the write itself lands
    expect(pendingWrites()).toBe(1)
    // the enqueue applied optimistically to the cache — the {v} doc shape
    expect(cacheGet('settings', 'nexow-locale')).toEqual({ v: 'es' })
  })

  it('setItem on the workspaces blob enqueues shredded tree + screen diffs', () => {
    const blob = makeBlob()
    set(window.localStorage, WORKSPACES_KEY, JSON.stringify(blob))

    expect(pendingWrites()).toBe(3) // tree + s1 + s2
    expect(hasPendingWrite('workspaces', TREE_DOC_ID)).toBe(true)
    expect(hasPendingWrite('screen', 's1')).toBe(true)
    expect(hasPendingWrite('screen', 's2')).toBe(true)
    // each enqueue applied to the cache: the shredded tree doc + one doc per screen
    expect(cacheGet<WorkspaceTreeDoc>('workspaces', TREE_DOC_ID)?.workspaces[0]?.dashboardIds).toEqual(['s1', 's2'])
    expect(cacheGet<Dashboard>('screen', 's1')?.widgets[0]?.title).toBe('One')
    expect(cacheGet<Dashboard>('screen', 's2')?.widgets[0]?.title).toBe('Two')
  })

  it('diffs against the cache: unchanged blob → nothing; one edited screen → one doc', () => {
    const blob = makeBlob()
    set(window.localStorage, WORKSPACES_KEY, JSON.stringify(blob)) // seeds the cache via enqueue
    __resetOutbox() // drop the queued writes; the cache keeps the docs

    // identical re-persist (the debounced persist fires on unrelated reactivity)
    set(window.localStorage, WORKSPACES_KEY, JSON.stringify(makeBlob()))
    expect(pendingWrites()).toBe(0)

    // move a widget on s2 only
    const edited = makeBlob()
    edited.workspaces[0]!.dashboards[1]!.widgets[0]!.fx = 0.42
    set(window.localStorage, WORKSPACES_KEY, JSON.stringify(edited))
    expect(pendingWrites()).toBe(1) // ONLY the edited screen — not the tree, not s1
    expect(hasPendingWrite('screen', 's2')).toBe(true)
    expect(cacheGet<Dashboard>('screen', 's2')?.widgets[0]?.fx).toBe(0.42)
    expect(cacheGet<Dashboard>('screen', 's1')?.widgets[0]?.fx).toBe(0.1) // untouched
  })

  it('withMirrorSuppressed writes replicate nothing (remote apply / device wipe)', () => {
    withMirrorSuppressed(() => {
      set(window.localStorage, 'nexow-locale', 'fr')
      set(window.localStorage, WORKSPACES_KEY, JSON.stringify(makeBlob()))
    })
    expect(pendingWrites()).toBe(0)
    // …and suppression lifts afterwards
    set(window.localStorage, 'nexow-locale', 'de')
    expect(pendingWrites()).toBe(1)
  })

  it('withMirrorSuppressedAsync holds suppression across awaits', async () => {
    await withMirrorSuppressedAsync(async () => {
      set(window.localStorage, 'nexow-appearance', '{"accent":"red"}')
      await new Promise((r) => setTimeout(r, 0)) // past the first macrotask boundary
      set(window.localStorage, 'nexow-locale', 'pt')
    })
    expect(pendingWrites()).toBe(0)
  })

  it('removeItem on a settings key tombstones its doc', () => {
    cacheSet('settings', 'nexow-locale', { v: 'es' }) // as hydration would have left it
    remove(window.localStorage, 'nexow-locale')

    expect(pendingWrites()).toBe(1)
    expect(hasPendingWrite('settings', 'nexow-locale')).toBe(true)
    expect(cacheHas('settings', 'nexow-locale')).toBe(false) // optimistic delete = tombstone
  })

  // Regression: the settings enqueue had no value-equality check. A remote apply
  // reloads the store, whose deep persist watcher re-writes the SAME string ~200ms
  // later (outside any suppression window) — without this compare, two tabs bump
  // the doc back and forth forever (~1s write/pull loop per settings key).
  it('re-writing the SAME settings value replicates nothing (remote-apply echo breaker)', () => {
    cacheSet('settings', 'nexow-appearance', { v: '{"accent":"red"}' }) // as a remote apply left it
    set(window.localStorage, 'nexow-appearance', '{"accent":"red"}') // the store's re-persist

    expect(pendingWrites()).toBe(0)

    // …while a real change still replicates.
    set(window.localStorage, 'nexow-appearance', '{"accent":"blue"}')
    expect(pendingWrites()).toBe(1)
    expect(cacheGet('settings', 'nexow-appearance')).toEqual({ v: '{"accent":"blue"}' })
  })

  it('removing a settings key the cloud never held tombstones nothing', () => {
    remove(window.localStorage, 'nexow-toolbar-hidden') // not in the doc cache
    expect(pendingWrites()).toBe(0)
  })

  it('non-owned and ephemeral keys never replicate; nor does removing the blob', () => {
    set(window.localStorage, 'nexow-panels-width', '320') // window-scoped chrome
    set(window.localStorage, 'nexow-window-view', 'ws-1') // window-scoped
    set(window.localStorage, 'nexow-sync-device', 'dev-1') // sync bookkeeping prefix
    set(window.localStorage, 'unrelated-key', 'x')
    // an unsuppressed removeItem of the layout blob must NOT nuke the cloud tree
    remove(window.localStorage, WORKSPACES_KEY)
    expect(pendingWrites()).toBe(0)
  })

  it('sessionStorage writes never replicate (window-scoped view state)', () => {
    set(window.sessionStorage, 'nexow-locale', 'xx')
    expect(sessionStorage.getItem('nexow-locale')).toBe('xx')
    expect(pendingWrites()).toBe(0)
  })

  it("mode 'local' replicates nothing (privacy mode keeps the device authoritative)", () => {
    setStorageMode('local')
    set(window.localStorage, 'nexow-locale', 'es')
    set(window.localStorage, WORKSPACES_KEY, JSON.stringify(makeBlob()))
    expect(pendingWrites()).toBe(0)
  })
})
