// END-TO-END for the chrome/settings half of cloud sync: does a preference set on
// one device actually arrive on another one?
//
// Same shape as cloudBoot.e2e.test.ts and the same reasoning behind it — the REAL
// modules (localMirror seam → outbox → cache → replicator hydrate/delta-pull →
// settings mirror + applier), REAL localStorage (happy-dom), and only the Supabase
// transport reimplemented in memory with migration 0039's semantics: one server clock
// per upsert statement, tombstones as rows, delta pulls filtered on updated_at.
//
// It exists because the settings inventory (SETTINGS_DOC_KEYS) is a hand-maintained
// list, and the two ways it goes wrong are both invisible from inside one device:
// a genuine preference is missing (it stops following the account), or a key that
// must stay device-local (toolbar tray edge — phone bottom vs desktop panel border)
// gets listed and starts yanking sibling devices. Both look perfectly healthy until
// you sign in somewhere else. So the assertions here are always "device B sees it"
// (or deliberately does not), never "device A enqueued something".
//
// Harness caveat, inherited: happy-dom's localStorage is a Proxy, so the prototype
// patch's `this === window.localStorage` guard can't match; the tests drive the seam
// through replicateLocalWrite(), the exact function the patch delegates to.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { isSettingsDocKey } from '~/sync/docTypes'
import { __resetDocCache } from '~/sync/cache'
import { flushOutbox, pendingWrites, __resetOutbox } from '~/sync/outbox'
import {
  hydrateFromCloud,
  registerSettingsApplier,
  startDocFeed,
  stopDocFeed,
  __resetReplicator
} from '~/sync/replicator'
import { replicateLocalWrite, __resetLocalMirror } from '~/sync/localMirror'
import { __resetCloudDb } from '~/sync/cloudDb'

const USER = 'user-chrome'
const CLOCK_BASE = Date.parse('2026-07-29T00:00:00.000Z')

interface UserDocRow {
  user_id: string
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
  origin: string | null
  updated_at: string
}

const userDocs = new Map<string, UserDocRow>()
let serverClock = 0

function nextServerTime(): string {
  serverClock += 1
  return new Date(CLOCK_BASE + serverClock * 1000).toISOString()
}

function docKey(collection: string, docId: string): string {
  return `${collection}${docId}`
}

function userDocsTable() {
  const eqs: [string, unknown][] = []
  let gtFilter: [string, string] | null = null
  let gteFilter: [string, string] | null = null
  let limitTo: number | null = null
  // The split boot hydration scopes its two halves by collection (see
  // DEFERRED_HYDRATION_COLLECTIONS).
  let inFilter: [string, string[]] | null = null
  let notInFilter: [string, string[]] | null = null

  function exec() {
    let rows = [...userDocs.values()].filter((r) =>
      eqs.every(([col, val]) => (r as unknown as Record<string, unknown>)[col] === val)
    )
    if (gtFilter) rows = rows.filter((r) => r.updated_at > gtFilter![1])
    if (gteFilter) rows = rows.filter((r) => r.updated_at >= gteFilter![1])
    const col = (r: UserDocRow, c: string) => String((r as unknown as Record<string, unknown>)[c])
    if (inFilter) rows = rows.filter((r) => inFilter![1].includes(col(r, inFilter![0])))
    if (notInFilter) rows = rows.filter((r) => !notInFilter![1].includes(col(r, notInFilter![0])))
    rows.sort((a, b) =>
      a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : a.doc_id < b.doc_id ? -1 : 1
    )
    if (limitTo != null) rows = rows.slice(0, limitTo)
    return { data: rows.map((r) => ({ ...r })), count: rows.length, error: null }
  }

  const q = {
    select() {
      return q
    },
    eq(col: string, val: unknown) {
      eqs.push([col, val])
      return q
    },
    gt(col: string, val: string) {
      gtFilter = [col, val]
      return q
    },
    gte(col: string, val: string) {
      gteFilter = [col, val]
      return q
    },
    in(col: string, vals: string[]) {
      inFilter = [col, vals]
      return q
    },
    not(col: string, _op: string, list: string) {
      notInFilter = [col, list.replace(/[()]/g, '').split(',')]
      return q
    },
    order() {
      return q
    },
    limit(n: number) {
      limitTo = n
      return q
    },
    async upsert(rows: Partial<UserDocRow>[], opts?: { onConflict?: string }) {
      if (opts?.onConflict !== 'user_id,collection,doc_id') {
        return { error: { message: 'upsert without the PK onConflict' } }
      }
      // One statement = one now(), exactly like the BEFORE INSERT OR UPDATE trigger.
      const ts = nextServerTime()
      for (const r of rows) {
        userDocs.set(docKey(r.collection!, r.doc_id!), {
          user_id: r.user_id as string,
          collection: r.collection!,
          doc_id: r.doc_id!,
          data: r.data ?? null,
          deleted: !!r.deleted,
          origin: (r.origin as string | null) ?? null,
          updated_at: ts
        })
      }
      return { error: null }
    },
    then(resolve: (v: ReturnType<typeof exec>) => void) {
      resolve(exec())
    }
  }
  return q
}

/** SUBSCRIBED immediately: that is what makes the replicator run its gap-recovery
 *  delta pull, which is the convergence path every case below drives. */
function makeChannel() {
  const ch = {
    on() {
      return ch
    },
    subscribe(cb?: (status: string) => void) {
      cb?.('SUBSCRIBED')
      return ch
    }
  }
  return ch
}

const client = {
  auth: {
    async getSession() {
      return {
        data: {
          session: { user: { id: USER }, access_token: 'a', refresh_token: 'r', expires_at: 9_999_999_999 }
        },
        error: null
      }
    },
    async refreshSession() {
      return { data: { session: { user: { id: USER }, expires_at: 9_999_999_999 } }, error: null }
    }
  },
  from(table: string) {
    if (table === 'user_docs') return userDocsTable()
    throw new Error(`unexpected table ${table}`)
  },
  channel: () => makeChannel(),
  async removeChannel() {
    return 'ok'
  }
}

/** Write a settings row as ANOTHER device would: foreign origin, server-clock bump. */
function peerSetting(key: string, value: string): void {
  userDocs.set(docKey('settings', key), {
    user_id: USER,
    collection: 'settings',
    doc_id: key,
    data: { v: value },
    deleted: false,
    origin: 'peer-dev:1',
    updated_at: nextServerTime()
  })
}

/** …and a peer REMOVING one (removeItem tombstones the doc; rows never leave). */
function peerRemoveSetting(key: string): void {
  userDocs.set(docKey('settings', key), {
    user_id: USER,
    collection: 'settings',
    doc_id: key,
    data: null,
    deleted: true,
    origin: 'peer-dev:1',
    updated_at: nextServerTime()
  })
}

function cloudSetting(key: string): UserDocRow | undefined {
  return userDocs.get(docKey('settings', key))
}

/** The full reset dance: this tab becomes a brand-new device (fresh singletons,
 *  fresh storage) while the CLOUD keeps its rows. */
function freshDevice(): void {
  __resetReplicator()
  __resetOutbox()
  __resetDocCache()
  __resetCloudDb()
  __resetLocalMirror()
  localStorage.clear()
  sessionStorage.clear()
}

/** Set a preference the way the app does: write localStorage, let the seam replicate. */
function setPref(key: string, value: string): void {
  localStorage.setItem(key, value)
  replicateLocalWrite(key, value)
}

const sessionUser = ref<{ sub?: string; id?: string } | null>(null)

/**
 * Every preference the chrome persists that a user expects to follow their account.
 * The dock five, panel behaviour, the rail's auto-hide, the tray's ring position and
 * the Copilot pointers — the set this suite exists to keep honest.
 */
const CHROME_PREFS: [string, string][] = [
  ['nexow-dock-items', JSON.stringify({ library: true, notifications: false })],
  ['nexow-dock-pos', '0.25'],
  ['nexow-dock-size', 'xl'],
  ['nexow-dock-autohide', 'false'],
  ['nexow-dock-visible', 'false'],
  ['nexow-panels-switcher', 'false'],
  ['nexow-panels-overlay', 'true'],
  ['nexow-panels-resizable', 'false'],
  ['nexow-panels-same-size', 'true'],
  ['nexow-workspace-rail-autohide', 'true'],
  ['nexow-copilot-tabs', JSON.stringify(['c-1', 'c-2'])]
]

/** Persisted, but per-DEVICE or per-WINDOW on purpose: a row for any of these is a bug
 *  in the other direction (sibling windows yanked around, phones adopting a desktop's
 *  geometry). */
const DEVICE_LOCAL: [string, string][] = [
  ['nexow-panels-width', '420'],
  ['nexow-account-open', 'true'],
  ['nexow-workspace-rail-open', 'false'],
  ['nexow-inbox-seen', '1753000000000'],
  ['nexow-reputation-seen', '{}'],
  ['nexow-explore-tile-spans', '{}'],
  ['nexow-marketplace-receipts', '[]'],
  ['nexow-sync-device', 'dev-1'],
  // Toolbar tray edge — form-factor geometry, not an account preference.
  ['nexow-toolbar-pos', JSON.stringify({ edge: 'left', pos: 0.75 })],
  // Dock RUNTIME state (folded, dragging, measured width) — not preferences.
  ['nexow-dock-collapsed', 'true'],
  ['nexow-dock-dragging', 'true'],
  ['nexow-dock-width', '160']
]

beforeEach(() => {
  userDocs.clear()
  serverClock = 0
  freshDevice()
  setStorageMode('local') // the pre-auth default; cases flip it like bootForUser does
  sessionUser.value = { sub: USER, id: USER }
  setSyncSession(client as unknown as SupabaseClient, sessionUser)
})

afterEach(() => {
  stopDocFeed()
  __resetOutbox()
  setStorageMode('local')
})

describe('chrome preferences end to end across devices', () => {
  it('every chrome preference set on device A is on device B after a cold boot', async () => {
    setStorageMode('cloud')
    await hydrateFromCloud()

    // --- device A: the user customises their chrome -------------------------------
    for (const [key, value] of CHROME_PREFS) setPref(key, value)
    expect(pendingWrites()).toBeGreaterThan(0)
    await flushOutbox()
    expect(pendingWrites()).toBe(0)

    for (const [key, value] of CHROME_PREFS) {
      const row = cloudSetting(key)
      expect(row, `${key} never reached the cloud`).toBeDefined()
      expect(row!.data, key).toEqual({ v: value })
    }

    // --- device B: a different machine signs in ------------------------------------
    freshDevice()
    setStorageMode('cloud')
    await hydrateFromCloud()

    // Hydration rewrites the mirror; every store reads its seed from localStorage on
    // boot, so this IS "the phone opens with the laptop's chrome".
    for (const [key, value] of CHROME_PREFS) {
      expect(localStorage.getItem(key), `${key} did not reach device B`).toBe(value)
    }
  })

  it('device-local and per-window state never becomes a row', async () => {
    setStorageMode('cloud')
    await hydrateFromCloud()

    for (const [key, value] of DEVICE_LOCAL) {
      expect(isSettingsDocKey(key), `${key} must not be replicated`).toBe(false)
      setPref(key, value)
    }
    await flushOutbox()
    expect([...userDocs.values()]).toEqual([])
  })

  it('a peer changing a preference reaches a running device live, through the applier', async () => {
    setStorageMode('cloud')
    await hydrateFromCloud()

    const applied: string[][] = []
    registerSettingsApplier((keys) => applied.push([...keys].sort()))

    // The device is up and subscribed. SUBSCRIBED runs the gap-recovery pull, which
    // is the same path a postgres_changes event schedules.
    startDocFeed(USER)
    await new Promise((r) => setTimeout(r, 50))

    // Seed this device's own tray spot; a peer's leftover cloud row must not yank it.
    localStorage.setItem('nexow-toolbar-pos', JSON.stringify({ edge: 'right', pos: 0.5 }))
    peerSetting('nexow-dock-size', 'xs')
    peerSetting('nexow-toolbar-pos', JSON.stringify({ edge: 'bottom', pos: 0.1 }))
    // A reconnect: realtime replays nothing it missed, so the (re)SUBSCRIBE pull is
    // what converges — the same idempotent path a live event schedules.
    stopDocFeed()
    startDocFeed(USER)
    await new Promise((r) => setTimeout(r, 100))

    expect(localStorage.getItem('nexow-dock-size')).toBe('xs')
    // Device-local geometry: peer row may sit in the cache, but must not rewrite the mirror.
    expect(JSON.parse(localStorage.getItem('nexow-toolbar-pos') ?? '{}')).toEqual({
      edge: 'right',
      pos: 0.5
    })
    // The applier is what turns a mirrored value into a live one — dock still applies;
    // toolbar pos is device-local and must not be listed.
    expect(applied.flat()).toEqual(expect.arrayContaining(['nexow-dock-size']))
    expect(applied.flat()).not.toContain('nexow-toolbar-pos')
  })

  it('a peer RESETTING a preference removes it here (tombstone, not a stale value)', async () => {
    setStorageMode('cloud')
    await hydrateFromCloud()
    setPref('nexow-dock-size', 'xl')
    await flushOutbox()

    freshDevice()
    setStorageMode('cloud')
    await hydrateFromCloud()
    expect(localStorage.getItem('nexow-dock-size')).toBe('xl')

    peerRemoveSetting('nexow-dock-size')
    startDocFeed(USER)
    await new Promise((r) => setTimeout(r, 100))

    // Gone, so the store falls back to its default instead of a value the account
    // no longer holds. (Theme deletes ride this exact path.)
    expect(localStorage.getItem('nexow-dock-size')).toBeNull()
    expect(cloudSetting('nexow-dock-size')?.deleted).toBe(true)
  })

  it('applying a peer value does not echo back into the outbox', async () => {
    setStorageMode('cloud')
    await hydrateFromCloud()
    startDocFeed(USER)
    await new Promise((r) => setTimeout(r, 50))

    peerSetting('nexow-panels-overlay', 'true')
    stopDocFeed()
    startDocFeed(USER)
    await new Promise((r) => setTimeout(r, 100))
    expect(localStorage.getItem('nexow-panels-overlay')).toBe('true')

    // The remote apply reloads the store, whose persist watcher re-writes the SAME
    // string a moment later — outside any suppression window. Without the value guard
    // that write would bump the row, ping the peer, and ping-pong forever.
    replicateLocalWrite('nexow-panels-overlay', 'true')
    expect(pendingWrites()).toBe(0)

    // A genuine change from this device still enqueues.
    setPref('nexow-panels-overlay', 'false')
    expect(pendingWrites()).toBe(1)
  })
})
