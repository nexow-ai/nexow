// END-TO-END cloud-mode boot, replication, migration, and wipe.
//
// This is the flagship harness for the cloud-default rewrite: every scenario runs
// through the REAL modules — hydrateFromCloud / the delta-pull feed / flushOutbox /
// migrateLegacyIfNeeded / wipeLocalData — against the REAL stores (~/widgets/db in
// both modes), REAL fake-indexeddb and REAL localStorage (happy-dom). The only
// substitute is the Supabase transport, reimplemented in memory with the semantics
// migration 0039 gives the server:
//
//   * user_docs as a Map keyed (collection, doc_id), where upsert bumps updated_at
//     from a MONOTONIC SERVER CLOCK — one timestamp per statement, exactly like the
//     BEFORE INSERT OR UPDATE trigger's now() (every row of a batch shares it);
//   * tombstones stay as rows (deleted = true, data = null);
//   * the legacy user_sync row + `sync` Storage bucket for the migration scenario;
//   * a no-op realtime channel that reports SUBSCRIBED — which is all the replicator
//     needs, because SUBSCRIBED triggers the same watermark delta pull a live event
//     would, and that pull is what the tests drive convergence through.
//
// Wiring note: the old loginMerge harness injected its double via
// mockNuxtImport('useSupabaseClient'/'useSupabaseUser'). The rewrite moved the auth
// seam into ~/sync/session (setSyncSession), which every sync/outbox/replicator call
// gates through — so this harness injects there directly and lets the app's real
// plugins boot against the dummy env like every other nuxt-env suite. Deterministic,
// and no hoisting dance.
//
// Harness caveat (environment, not product): happy-dom's localStorage is a Proxy, so
// inside a patched Storage.prototype.setItem `this` is the proxy TARGET and the
// installer's `this === window.localStorage` guard never matches. The tests therefore
// drive the mirror seam through its exported entry point, replicateLocalWrite() —
// the exact function the prototype patch delegates to in a real browser.
//
// "Devices" are time-sliced: the module singletons are one device at a time, and
// freshDevice() (the full __reset dance + storage clear, with the cloud Maps kept)
// turns the harness into the next device, exactly like the old harness's beforeEach.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  addVersion,
  deleteWidgetRecord,
  exportWidgetDb,
  getLibrary,
  getWidgetRecord,
  importWidgetDb,
  type WidgetRecord
} from '~/widgets/db'
import { wipeLocalData } from '~/backup'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { rowFromRecord } from '~/sync/docTypes'
import { cacheHas, cacheReplaceAll, watermark, __resetDocCache } from '~/sync/cache'
import { flushOutbox, pendingWrites, __resetOutbox } from '~/sync/outbox'
import {
  cloudHydrated,
  feedStatus,
  hydrateFromCloud,
  registerSettingsApplier,
  registerWorkspacesAdopter,
  startDocFeed,
  stopDocFeed,
  __resetReplicator
} from '~/sync/replicator'
import { replicateLocalWrite, WORKSPACES_KEY, __resetLocalMirror } from '~/sync/localMirror'
import { __resetCloudDb } from '~/sync/cloudDb'
import { migrateLegacyIfNeeded } from '~/sync/migrateLegacy'

// ---- the in-memory Supabase double -------------------------------------------------

const USER = 'user-1'
const CLOCK_BASE = Date.parse('2026-07-14T00:00:00.000Z')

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
const userSecrets = new Map<string, string>()
const legacyObjects = new Map<string, string>()
let legacyMeta: Record<string, unknown> | null = null
let serverClock = 0
let upsertCalls = 0
/** Every watermark the client filtered a delta pull with (gt on updated_at). */
const deltaPullMarks: string[] = []

function nextServerTime(): string {
  serverClock += 1
  return new Date(CLOCK_BASE + serverClock * 1000).toISOString()
}

function docKey(collection: string, docId: string): string {
  return `${collection}${docId}`
}

/** The user_docs query/upsert surface the outbox + replicator + migration use:
 *  select().eq().order().range() | .limit() | .gt(), select(count head), upsert. */
function userDocsTable() {
  const eqs: [string, unknown][] = []
  let gtFilter: [string, string] | null = null
  let head = false
  let rangeFrom: number | null = null
  let rangeTo: number | null = null
  let limitTo: number | null = null

  function exec() {
    let rows = [...userDocs.values()].filter((r) =>
      eqs.every(([col, val]) => (r as unknown as Record<string, unknown>)[col] === val)
    )
    if (gtFilter) {
      const [col, val] = gtFilter
      rows = rows.filter((r) => ((r as unknown as Record<string, unknown>)[col] as string) > val)
    }
    rows.sort((a, b) => (a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : 0))
    if (head) return { data: null, count: rows.length, error: null }
    if (rangeFrom != null && rangeTo != null) rows = rows.slice(rangeFrom, rangeTo + 1)
    else if (limitTo != null) rows = rows.slice(0, limitTo)
    return { data: rows.map((r) => ({ ...r })), count: rows.length, error: null }
  }

  const q = {
    select(_cols?: string, opts?: { count?: string; head?: boolean }) {
      head = !!opts?.head
      return q
    },
    eq(col: string, val: unknown) {
      eqs.push([col, val])
      return q
    },
    gt(col: string, val: string) {
      gtFilter = [col, val]
      deltaPullMarks.push(val)
      return q
    },
    order() {
      return q
    },
    range(from: number, to: number) {
      rangeFrom = from
      rangeTo = to
      return q
    },
    limit(n: number) {
      limitTo = n
      return q
    },
    async upsert(rows: Partial<UserDocRow>[], opts?: { onConflict?: string }) {
      if (opts?.onConflict !== 'user_id,collection,doc_id') {
        return { error: { message: `upsert without the PK onConflict: ${String(opts?.onConflict)}` } }
      }
      upsertCalls += 1
      // One statement = one now(): every row of the batch shares the timestamp,
      // like the server trigger. The clock is strictly monotonic per statement.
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

/** Minimal single-row table (profiles / legacy user_sync): select().eq().maybeSingle(). */
function singleRowTable(row: () => unknown) {
  const q = {
    select() {
      return q
    },
    eq() {
      return q
    },
    async maybeSingle() {
      return { data: row(), error: null }
    },
    async single() {
      const data = row()
      return data ? { data, error: null } : { data: null, error: { message: 'not found' } }
    }
  }
  return q
}

const client = {
  auth: {
    async getSession() {
      return {
        data: {
          session: {
            user: { id: USER },
            access_token: 'a',
            refresh_token: 'r',
            expires_at: 9_999_999_999 // far future: liveUid never takes the refresh path
          }
        },
        error: null
      }
    },
    async refreshSession() {
      return { data: { session: { user: { id: USER }, expires_at: 9_999_999_999 } }, error: null }
    },
    async signOut() {
      return { error: null }
    },
    onAuthStateChange() {
      return { data: { subscription: { unsubscribe() {} } } }
    }
  },
  from(table: string) {
    if (table === 'user_docs') return userDocsTable()
    if (table === 'profiles') return singleRowTable(() => ({ id: USER, storage_mode: 'cloud' }))
    if (table === 'user_sync') return singleRowTable(() => legacyMeta)
    throw new Error(`unexpected table ${table}`)
  },
  async rpc(fn: string) {
    if (fn !== 'user_docs_wipe') return { data: null, error: { message: `unknown rpc ${fn}` } }
    // security-definer wipe: the caller's docs and secrets leave together.
    userDocs.clear()
    userSecrets.clear()
    return { data: null, error: null }
  },
  storage: {
    from(bucket: string) {
      return {
        async download(path: string) {
          const text = bucket === 'sync' ? legacyObjects.get(path) : undefined
          if (text == null) return { data: null, error: { message: 'Object not found' } }
          return { data: { text: async () => text }, error: null }
        }
      }
    }
  },
  // The no-op realtime feed: SUBSCRIBED immediately, which makes the replicator run
  // its gap-recovery delta pull — the convergence path every scenario drives.
  channel(_topic: string) {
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
  },
  async removeChannel() {
    return 'ok'
  }
}

/** Seed the legacy snapshot surfaces, as if this account synced pre-rewrite. */
function seedLegacySnapshot(bundle: unknown): void {
  const path = `${USER}/1-legacy.json`
  legacyObjects.set(path, JSON.stringify(bundle))
  legacyMeta = {
    user_id: USER,
    revision: 1,
    checksum: 'legacy',
    storage_path: path,
    device_id: 'peer',
    includes_secrets: false,
    bundle_version: 1,
    updated_at: new Date(0).toISOString()
  }
}

/** Write rows as a PEER device would (foreign origin, server-clock bump). */
function peerUpsert(rows: { collection: string; doc_id: string; data?: unknown; deleted?: boolean }[]): void {
  const ts = nextServerTime()
  for (const r of rows) {
    userDocs.set(docKey(r.collection, r.doc_id), {
      user_id: USER,
      collection: r.collection,
      doc_id: r.doc_id,
      data: r.deleted ? null : (r.data ?? null),
      deleted: !!r.deleted,
      origin: 'peer-dev:1',
      updated_at: ts
    })
  }
}

function cloudDoc(collection: string, docId: string): UserDocRow | undefined {
  return userDocs.get(docKey(collection, docId))
}

function cloudCollections(): string[] {
  return [...userDocs.values()].map((r) => `${r.collection}/${r.doc_id}`).sort()
}

function snapshotCloudRows(): UserDocRow[] {
  return [...userDocs.values()].map((r) => structuredClone(r))
}

// ---- fixtures -----------------------------------------------------------------------

function widgetRecordFixture(widgetId: string): WidgetRecord {
  return {
    widgetId,
    versions: [{ id: `v-${widgetId}`, prompt: 'p', code: `// ${widgetId}`, createdAt: 1 }],
    activeVersionId: `v-${widgetId}`
  }
}

/** A one-workspace / one-screen / one-widget workspaces blob, as JSON. */
function treeJson(screenId: string, widgetId: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    workspaces: [
      {
        id: 'ws1',
        name: 'Workspace 1',
        dashboards: [
          { id: screenId, name: screenId, widgets: [{ id: widgetId, x: 0, y: 0, w: 4, h: 3 }], groups: [] }
        ]
      }
    ]
  })
}

function parseTree(json: string) {
  return JSON.parse(json) as {
    workspaces: { id: string; dashboards: { id: string; widgets: { id: string }[] }[] }[]
  }
}

function emptyDump() {
  return { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [], thumbnails: [] }
}

// ---- device lifecycle ----------------------------------------------------------------

const sessionUser = ref<{ sub?: string; id?: string } | null>(null)

/** The full-reset dance: this browser tab becomes a brand-new device (fresh module
 *  singletons, fresh storage) while the CLOUD double keeps its rows. */
function freshDevice(): void {
  __resetReplicator()
  __resetOutbox()
  __resetDocCache()
  __resetCloudDb()
  __resetLocalMirror()
  localStorage.clear()
  sessionStorage.clear()
}

beforeEach(() => {
  // Cloud side.
  userDocs.clear()
  userSecrets.clear()
  legacyObjects.clear()
  legacyMeta = null
  serverClock = 0
  upsertCalls = 0
  deltaPullMarks.length = 0
  // Device side. (test/setup.ts already swapped in a fresh IDBFactory.)
  freshDevice()
  // The pre-auth default; cloud scenarios flip it explicitly, like bootForUser does.
  setStorageMode('local')
  sessionUser.value = { sub: USER, id: USER }
  setSyncSession(client as unknown as SupabaseClient, sessionUser)
})

afterEach(() => {
  stopDocFeed()
  __resetOutbox() // drop stray debounce timers so they can't fire into the next test
  setStorageMode('local')
})

// ---- scenarios ------------------------------------------------------------------------

describe('cloud-default end to end', () => {
  it('first cloud boot: empty hydrate is default state; local edits flush as rows; a second device sees them', async () => {
    setStorageMode('cloud')

    // 1. First boot of a brand-new account: hydration completes into default state.
    await hydrateFromCloud()
    expect(cloudHydrated().value).toBe(true)
    expect(await getWidgetRecord('w-first')).toBeUndefined()
    expect(await getLibrary()).toEqual([])
    expect(localStorage.getItem(WORKSPACES_KEY)).toBeNull()
    expect(userDocs.size).toBe(0)

    // 2. Work happens: a widget through the real store seam, a layout write through
    //    the mirror seam, a durable settings key.
    const version = await addVersion('w-first', { prompt: 'make a ticker', code: '// first widget' })
    const layout = treeJson('s1', 'w-first')
    localStorage.setItem(WORKSPACES_KEY, layout)
    replicateLocalWrite(WORKSPACES_KEY, layout) // what the Storage patch does in a real browser
    localStorage.setItem('nexow-locale', 'es')
    replicateLocalWrite('nexow-locale', 'es')

    expect(pendingWrites()).toBeGreaterThan(0)
    await flushOutbox()
    expect(pendingWrites()).toBe(0)

    // 3. The cloud now holds exactly the four docs, in their collections.
    expect(cloudCollections()).toEqual([
      'screen/s1',
      'settings/nexow-locale',
      'widget/w-first',
      'workspaces/tree'
    ])
    const widgetRow = cloudDoc('widget', 'w-first')!
    expect(widgetRow.deleted).toBe(false)
    expect((widgetRow.data as WidgetRecord).activeVersionId).toBe(version.id)
    expect((widgetRow.data as WidgetRecord).versions[0]!.code).toBe('// first widget')
    expect(widgetRow.origin).toBeTruthy() // stamped for echo suppression
    expect(cloudDoc('workspaces', 'tree')!.data).toMatchObject({
      workspaces: [{ id: 'ws1', dashboardIds: ['s1'] }]
    })
    expect(cloudDoc('screen', 's1')!.data).toMatchObject({ id: 's1', widgets: [{ id: 'w-first' }] })
    expect(cloudDoc('settings', 'nexow-locale')!.data).toEqual({ v: 'es' })

    // 4. A SECOND fresh device signs in and hydrates the same account.
    freshDevice()
    const upsertsBefore = upsertCalls
    await hydrateFromCloud()

    // Hydration is read-only — no echo back into the cloud, nothing queued.
    expect(upsertCalls).toBe(upsertsBefore)
    expect(pendingWrites()).toBe(0)

    // The widget reads back through the same store seam…
    const rec = await getWidgetRecord('w-first')
    expect(rec?.versions[0]?.prompt).toBe('make a ticker')
    expect(rec?.activeVersionId).toBe(version.id)
    // …and the layout + settings mirrors were rewritten for the synchronous boot path.
    const blob = parseTree(localStorage.getItem(WORKSPACES_KEY)!)
    expect(blob.workspaces[0]!.dashboards.map((d) => d.id)).toEqual(['s1'])
    expect(blob.workspaces[0]!.dashboards[0]!.widgets.map((w) => w.id)).toEqual(['w-first'])
    expect(localStorage.getItem('nexow-locale')).toBe('es')
  })

  it('remote change application: a peer device\'s rows land through the live delta-pull path', async () => {
    setStorageMode('cloud')
    await hydrateFromCloud() // empty account, watermark starts blank

    const adopted: { workspaces: { dashboards: unknown[] }[] }[] = []
    const appliedSettingKeys: string[] = []
    registerWorkspacesAdopter((blob) => adopted.push(blob as never))
    registerSettingsApplier((keys) => appliedSettingKeys.push(...keys))

    // A peer device writes a widget, its screen, the tree, and a settings doc.
    peerUpsert([
      { collection: 'widget', doc_id: 'w-remote', data: widgetRecordFixture('w-remote') },
      {
        collection: 'screen',
        doc_id: 's-remote',
        data: { id: 's-remote', name: 'Remote', widgets: [{ id: 'w-remote', x: 0, y: 0, w: 4, h: 3 }], groups: [] }
      },
      {
        collection: 'workspaces',
        doc_id: 'tree',
        data: { schemaVersion: 1, workspaces: [{ id: 'ws1', name: 'Workspace 1', dashboardIds: ['s-remote'] }] }
      },
      { collection: 'settings', doc_id: 'nexow-locale', data: { v: 'es' } }
    ])

    // The feed comes up; SUBSCRIBED runs the same watermark pull a live event would.
    startDocFeed(USER)
    await vi.waitFor(async () => {
      expect(await getWidgetRecord('w-remote')).toBeTruthy()
    })
    expect(feedStatus().value).toBe('live')

    // Cache → store seam.
    expect((await getWidgetRecord('w-remote'))!.versions[0]!.code).toBe('// w-remote')
    // Workspaces mirror rewritten and adopted in place.
    const blob = parseTree(localStorage.getItem(WORKSPACES_KEY)!)
    expect(blob.workspaces[0]!.dashboards.map((d) => d.id)).toEqual(['s-remote'])
    expect(adopted.length).toBeGreaterThan(0)
    expect(adopted.at(-1)!.workspaces[0]!.dashboards).toHaveLength(1)
    // Settings fan-out: mirror written, applier pinged with the changed key.
    expect(localStorage.getItem('nexow-locale')).toBe('es')
    expect(appliedSettingKeys).toContain('nexow-locale')

    stopDocFeed()
    expect(feedStatus().value).toBe('off')
  })

  it('tombstone LWW: a widget deleted on device A disappears from device B via the watermark delta pull', async () => {
    setStorageMode('cloud')

    // Device A creates the widget.
    await hydrateFromCloud()
    await addVersion('w-lww', { prompt: 'p', code: '// doomed' })
    await flushOutbox()
    const rowsAtT1 = snapshotCloudRows()

    // Device B hydrates and sees it; remember B's exact state (cache + watermark).
    freshDevice()
    await hydrateFromCloud()
    expect(await getWidgetRecord('w-lww')).toBeTruthy()
    const bWatermark = watermark()
    expect(bWatermark).toBeTruthy()

    // Back on device A: delete + flush. The cascade tombstones (widget + state +
    // thumbnail) land as rows with a NEWER server timestamp — LWW authority.
    freshDevice()
    await hydrateFromCloud()
    await deleteWidgetRecord('w-lww')
    await flushOutbox()
    const tombstone = cloudDoc('widget', 'w-lww')!
    expect(tombstone.deleted).toBe(true)
    expect(tombstone.data).toBeNull()
    expect(tombstone.updated_at > bWatermark).toBe(true)

    // Device B again, restored to its pre-delete state: the feed's gap-recovery
    // pull (updated_at > B's watermark) must deliver ONLY the tombstones and
    // remove the record from B's working set.
    freshDevice()
    cacheReplaceAll(rowsAtT1.map(rowFromRecord))
    expect(watermark()).toBe(bWatermark)
    expect(cacheHas('widget', 'w-lww')).toBe(true)
    deltaPullMarks.length = 0

    startDocFeed(USER)
    await vi.waitFor(async () => {
      expect(await getWidgetRecord('w-lww')).toBeUndefined()
    })
    // It was a DELTA pull from B's watermark, not a full re-hydration…
    expect(deltaPullMarks).toContain(bWatermark)
    // …the record is gone from the cache, and the watermark advanced past the delete.
    expect(cacheHas('widget', 'w-lww')).toBe(false)
    expect(watermark() > bWatermark).toBe(true)
  })

  it('legacy migration: snapshot + device stores union up once (device wins per doc); re-run is a no-op', async () => {
    // Mode stays 'local' during the migration — bootForUser flips to cloud only
    // AFTER migrateLegacyIfNeeded, so exportBundle still reads IndexedDB.

    // The legacy cloud snapshot (pre-rewrite user_sync + storage blob)…
    seedLegacySnapshot({
      format: 'nexow-backup',
      bundleVersion: 1,
      exportedAt: 0,
      includesSecrets: false,
      local: {
        [WORKSPACES_KEY]: treeJson('legacy-cloud-screen', 'w-mig-cloud'),
        'nexow-locale': 'es'
      },
      widgets: { ...emptyDump(), widgets: [widgetRecordFixture('w-mig-cloud')] },
      connections: [],
      secrets: []
    })
    // …and DIFFERENT work still sitting in the device's local-first stores.
    await importWidgetDb({ ...emptyDump(), widgets: [widgetRecordFixture('w-mig-local')] })
    localStorage.setItem(WORKSPACES_KEY, treeJson('legacy-local-screen', 'w-mig-local'))
    localStorage.setItem('nexow-locale', 'en')

    expect(await migrateLegacyIfNeeded()).toBe(true)

    // The union: both widgets, both screens, one tree, one settings doc.
    expect(cloudCollections()).toEqual([
      'screen/legacy-cloud-screen',
      'screen/legacy-local-screen',
      'settings/nexow-locale',
      'widget/w-mig-cloud',
      'widget/w-mig-local',
      'workspaces/tree'
    ])
    // Per-doc tiebreak: where both sides hold the same doc, the DEVICE wins — the
    // tree doc and the locale are the device's copies. (The legacy cloud screen
    // survives as its own doc but is orphaned from the tree — the per-doc model.)
    expect(cloudDoc('workspaces', 'tree')!.data).toEqual({
      schemaVersion: 1,
      workspaces: [{ id: 'ws1', name: 'Workspace 1', dashboardIds: ['legacy-local-screen'] }]
    })
    expect(cloudDoc('settings', 'nexow-locale')!.data).toEqual({ v: 'en' })
    expect(cloudDoc('widget', 'w-mig-cloud')!.deleted).toBe(false)
    expect(cloudDoc('widget', 'w-mig-local')!.deleted).toBe(false)

    // Running it again is a no-op: the probe sees rows and never re-exports.
    const rowCount = userDocs.size
    const upsertsBefore = upsertCalls
    expect(await migrateLegacyIfNeeded()).toBe(false)
    expect(userDocs.size).toBe(rowCount)
    expect(upsertCalls).toBe(upsertsBefore)

    // And the migrated union is exactly what the subsequent cloud boot hydrates.
    setStorageMode('cloud')
    freshDevice()
    await hydrateFromCloud()
    expect((await getWidgetRecord('w-mig-cloud'))?.versions[0]?.code).toBe('// w-mig-cloud')
    expect((await getWidgetRecord('w-mig-local'))?.versions[0]?.code).toBe('// w-mig-local')
    const blob = parseTree(localStorage.getItem(WORKSPACES_KEY)!)
    expect(blob.workspaces[0]!.dashboards.map((d) => d.id)).toEqual(['legacy-local-screen'])
  })

  it('logout wipe: the device is cleared; nexow-accounts and nexow-keyring survive', async () => {
    // wipeLocalData dispatches through the store seam, so the IndexedDB clear only
    // runs in LOCAL mode — the privacy-mode sign-out path. (In cloud mode the same
    // call routes importWidgetDb to the cloud driver and leaves the nexow-widgets
    // database untouched — see the cloud-logout residue finding in the report.)

    // Populate the device: widget stores, layout, prefs, sync bookkeeping…
    await importWidgetDb({
      ...emptyDump(),
      widgets: [widgetRecordFixture('w-wipe')],
      state: [{ widgetId: 'w-wipe', state: { n: 1 } }]
    })
    localStorage.setItem(WORKSPACES_KEY, treeJson('s-wipe', 'w-wipe'))
    localStorage.setItem('nexow-locale', 'es')
    localStorage.setItem('nexow-sync-device', 'device-1')
    localStorage.setItem('unrelated-key', 'keep me')
    // …plus the per-account databases the wipe must and must not touch.
    await createRawDb('nexow-agents')
    await createRawDb('nexow-accounts')
    await createRawDb('nexow-keyring')

    const before = await exportWidgetDb()
    expect(before.widgets).toHaveLength(1)

    await wipeLocalData()

    // Every widget store is empty again.
    const after = await exportWidgetDb()
    expect(after.widgets).toEqual([])
    expect(after.library).toEqual([])
    expect(after.links).toEqual([])
    expect(after.state).toEqual([])
    expect(after.groups).toEqual([])
    expect(after.usage).toEqual([])
    expect(after.thumbnails).toEqual([])
    // Owned localStorage keys — content AND sync bookkeeping — are gone; foreign
    // keys are not ours to delete.
    expect(localStorage.getItem(WORKSPACES_KEY)).toBeNull()
    expect(localStorage.getItem('nexow-locale')).toBeNull()
    expect(localStorage.getItem('nexow-sync-device')).toBeNull()
    expect(localStorage.getItem('unrelated-key')).toBe('keep me')
    // The agents DB is deleted (fire-and-forget, so poll)…
    await vi.waitFor(async () => {
      const names = (await indexedDB.databases()).map((d) => d.name)
      expect(names).not.toContain('nexow-agents')
    })
    // …while other accounts' sealed sessions and the device keyring SURVIVE —
    // they are what makes reload-free account re-entry possible.
    const names = (await indexedDB.databases()).map((d) => d.name)
    expect(names).toContain('nexow-accounts')
    expect(names).toContain('nexow-keyring')
  })
})

/** Create a tiny raw IndexedDB database with one record, then close it (an open
 *  handle would block wipeLocalData's deleteDatabase). */
async function createRawDb(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('kv')
    }
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction('kv', 'readwrite')
      tx.objectStore('kv').put('v', 'k')
      tx.oncomplete = () => {
        db.close()
        resolve()
      }
      tx.onerror = () => reject(tx.error ?? new Error('tx failed'))
    }
    req.onerror = () => reject(req.error ?? new Error('open failed'))
  })
}
