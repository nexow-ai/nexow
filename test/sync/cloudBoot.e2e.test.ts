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
import { FLUSH_TIER_MS, rowFromRecord, type DocCollection } from '~/sync/docTypes'
import { cacheHas, cacheReplaceAll, watermark, __resetDocCache } from '~/sync/cache'
import { flushOutbox, pendingWrites, __resetOutbox } from '~/sync/outbox'
import {
  cloudHydrated,
  DEFERRED_HYDRATION_COLLECTIONS,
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
import { LAZY_CHILD_COLLECTIONS } from '~/sync/residency'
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
/** Fault injection: when set, upsert statement number >= this fails (network drop
 *  mid-migration). 1-based against upsertCalls. */
let upsertFailFrom: number | null = null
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
  // The split boot hydration scopes its two halves by collection (see
  // DEFERRED_HYDRATION_COLLECTIONS).
  let inFilter: [string, string[]] | null = null
  let notInFilter: [string, string[]] | null = null

  function exec() {
    let rows = [...userDocs.values()].filter((r) =>
      eqs.every(([col, val]) => (r as unknown as Record<string, unknown>)[col] === val)
    )
    if (gtFilter) {
      const [col, val] = gtFilter
      rows = rows.filter((r) => ((r as unknown as Record<string, unknown>)[col] as string) > val)
    }
    const cell = (r: UserDocRow, c: string) => String((r as unknown as Record<string, unknown>)[c])
    if (inFilter) rows = rows.filter((r) => inFilter![1].includes(cell(r, inFilter![0])))
    if (notInFilter) rows = rows.filter((r) => !notInFilter![1].includes(cell(r, notInFilter![0])))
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
      if (upsertFailFrom != null && upsertCalls >= upsertFailFrom) {
        return { error: { message: 'injected batch failure' } }
      }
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
  async rpc(fn: string, args?: Record<string, unknown>) {
    if (fn === 'patch_user_doc') {
      // The same merge as supabase/migrations/20261117190000_patch_user_doc.sql: only the named
      // keys change, a missing row is created only from a create payload, a tombstone stays.
      const a = args as { p_collection: string, p_doc_id: string, p_set: Record<string, unknown>, p_unset: string[], p_origin: string | null, p_create: Record<string, unknown> | null }
      const k = docKey(a.p_collection, a.p_doc_id)
      const row = userDocs.get(k)
      const merge = (base: unknown) => {
        const out: Record<string, unknown> = { ...((base as Record<string, unknown> | null) ?? {}) }
        for (const key of a.p_unset ?? []) delete out[key]
        return Object.assign(out, a.p_set)
      }
      if (row?.deleted) return { data: null, error: null }
      const ts = nextServerTime()
      if (!row) {
        if (a.p_create) {
          userDocs.set(k, { user_id: USER, collection: a.p_collection, doc_id: a.p_doc_id, data: merge(a.p_create), deleted: false, origin: a.p_origin ?? null, updated_at: ts })
        }
        return { data: null, error: null }
      }
      userDocs.set(k, { ...row, data: merge(row.data), origin: a.p_origin ?? row.origin, updated_at: ts })
      return { data: null, error: null }
    }
    if (fn === 'user_docs_by_prefix') {
      // supabase/migrations/20261117210000_user_docs_prefix_read.sql: one widget's child rows by id prefix.
      const a = args as { p_collection: string, p_prefix: string, p_after?: string, p_limit?: number, p_live_only?: boolean }
      const rows = [...userDocs.values()]
        .filter((r) => r.collection === a.p_collection && r.doc_id.startsWith(a.p_prefix)
          && (a.p_after == null || r.doc_id > a.p_after) && (!a.p_live_only || !r.deleted))
        .sort((x, y) => (x.doc_id < y.doc_id ? -1 : 1))
        .slice(0, Math.min(a.p_limit ?? 1000, 1000))
      return { data: rows, error: null }
    }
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
  upsertFailFrom = null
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
    //    the mirror seam (a doc-outbox no-op — layout rides workspace_layouts via
    //    sync/layoutSync, not user_docs), a durable settings key.
    const version = await addVersion('w-first', { prompt: 'make a ticker', code: '// first widget' })
    const layout = treeJson('s1', 'w-first')
    localStorage.setItem(WORKSPACES_KEY, layout)
    replicateLocalWrite(WORKSPACES_KEY, layout) // what the Storage patch does in a real browser
    localStorage.setItem('nexow-locale', 'es')
    replicateLocalWrite('nexow-locale', 'es')

    expect(pendingWrites()).toBeGreaterThan(0)
    await flushOutbox()
    expect(pendingWrites()).toBe(0)

    // 3. The cloud now holds exactly the widget's docs and the settings doc — no layout
    //    docs; the workspaces blob stays out of user_docs entirely. A widget is THREE
    //    collections (head + one doc per version + one per chat message), so the version
    //    id — which is random — is normalized out of this comparison.
    expect(cloudCollections().map((k) => k.replace(/^widget-version\/w-first:.+$/, 'widget-version/w-first:<id>')))
      .toEqual([
        'settings/nexow-locale',
        `widget-version/w-first:<id>`,
        'widget/w-first'
      ])
    const widgetRow = cloudDoc('widget', 'w-first')!
    expect(widgetRow.deleted).toBe(false)
    // The head carries the active pointer; the code lives in the version's own doc.
    expect((widgetRow.data as WidgetRecord).activeVersionId).toBe(version.id)
    const versionRow = cloudDoc('widget-version', `w-first:${version.id}`)!
    expect((versionRow.data as { version: { code: string } }).version.code).toBe('// first widget')
    expect(widgetRow.origin).toBeTruthy() // stamped for echo suppression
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
    // …and the settings mirror was rewritten for the synchronous boot path. The
    // LAYOUT mirror is not: layout hydration is startLayoutSync's job (from the
    // workspace_layouts row), outside this doc-replication seam.
    expect(localStorage.getItem(WORKSPACES_KEY)).toBeNull()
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
    // The workspaces MIRROR is rewritten from the legacy rows (it backs the synchronous
    // boot read and layoutSync's seed for an account with no cloud layout row yet)...
    const blob = parseTree(localStorage.getItem(WORKSPACES_KEY)!)
    expect(blob.workspaces[0]!.dashboards.map((d) => d.id)).toEqual(['s-remote'])
    // ...but legacy rows are NOT adopted into the live canvas. public.workspace_layouts is
    // the authoritative home; adopting pre-cutover 'workspaces'/'screen' rows fed a stale
    // tree into useDashboards, which pushed it into that row and reset every device.
    expect(adopted).toEqual([])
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
    // pull (updated_at newer than B's watermark, minus the 30s commit-skew window)
    // must deliver the tombstones and remove the record from B's working set.
    freshDevice()
    cacheReplaceAll(rowsAtT1.map(rowFromRecord))
    expect(watermark()).toBe(bWatermark)
    expect(cacheHas('widget', 'w-lww')).toBe(true)
    deltaPullMarks.length = 0

    startDocFeed(USER)
    await vi.waitFor(async () => {
      expect(await getWidgetRecord('w-lww')).toBeUndefined()
    })
    // It was a DELTA pull cut at B's watermark minus the skew overlap (updated_at
    // is transaction-START time — see WATERMARK_SKEW_MS), not a full re-hydration…
    expect(deltaPullMarks).toContain(new Date(Date.parse(bWatermark) - 30_000).toISOString())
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

    // The union: both widgets, both screens, one tree, one settings doc — plus the
    // completion marker, written in the FINAL batch. Each widget arrives DECOMPOSED (head +
    // one doc per version), so the migration lands in the split form rather than recreating
    // the monolithic row.
    //
    // 'meta/vault-rev' rides the same batch: the migration writes credentials straight
    // through setVaultSecrets (not vaultCacheSet), and user_secrets has no realtime feed,
    // so without an explicit announcement the account's OTHER devices would apply these
    // connection docs against a vault snapshot taken before the secrets existed and flag
    // every migrated connection as credentials-unavailable, permanently.
    expect(cloudCollections()).toEqual([
      'meta/migrated',
      'meta/vault-rev',
      'screen/legacy-cloud-screen',
      'screen/legacy-local-screen',
      'settings/nexow-locale',
      'widget-version/w-mig-cloud:v-w-mig-cloud',
      'widget-version/w-mig-local:v-w-mig-local',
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

    // Running it again is a no-op: the probe sees the completion marker and never
    // re-exports (row COUNT alone must not gate the skip — see the partial-flush
    // resume scenario below).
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

  it('a partially-flushed migration resumes on a later boot instead of stranding the remainder', async () => {
    // Regression: the skip probe used to be "any rows exist". A migration whose
    // flush died mid-way left the delivered batches in the cloud, so every later
    // boot skipped migration forever — the un-flushed remainder lived only in the
    // (tab-lifetime) outbox and vanished with the tab. The skip is now keyed on a
    // completion MARKER written in the final batch.

    // 60 widgets on the device → 60 widget docs + the marker = two 50-row batches.
    const widgets = Array.from({ length: 60 }, (_, i) =>
      widgetRecordFixture(`w-part-${String(i).padStart(2, '0')}`)
    )
    await importWidgetDb({ ...emptyDump(), widgets })

    upsertFailFrom = 2 // batch 1 lands; batch 2 (carrying the marker) dies on the wire
    await expect(migrateLegacyIfNeeded()).rejects.toThrow(/could not reach the cloud/)
    expect(userDocs.size).toBe(50) // the partial batch really is in the cloud…
    expect(cloudDoc('meta', 'migrated')).toBeUndefined() // …but nothing says "done"

    // The tab closes (worst case: the re-queued outbox remainder is gone with it).
    upsertFailFrom = null
    freshDevice()
    // The device's local-first stores are still intact — migration deleted nothing.

    // Next boot: no marker → the union re-runs (idempotent upserts, device wins)
    // and this time the marker rides the final batch.
    expect(await migrateLegacyIfNeeded()).toBe(true)
    expect(cloudDoc('meta', 'migrated')).toBeDefined()
    expect([...userDocs.values()].filter((r) => r.collection === 'widget')).toHaveLength(60)
    for (const w of widgets) expect(cloudDoc('widget', w.widgetId)!.deleted).toBe(false)

    // And now it IS a no-op.
    const upsertsBefore = upsertCalls
    expect(await migrateLegacyIfNeeded()).toBe(false)
    expect(upsertCalls).toBe(upsertsBefore)
  })

  it('a migrated account remembers it on the device, so later boots skip the probe round trip', async () => {
    await migrateLegacyIfNeeded() // first boot: migrates (or marks) and writes the marker
    expect(cloudDoc('meta', 'migrated')).toBeDefined()
    expect(localStorage.getItem(`nexow-migrated:${USER}`)).toBe('1')

    // With the hint set the cloud is not consulted at all: even a vanished marker
    // row produces no migration and no write.
    userDocs.clear()
    const upsertsBefore = upsertCalls
    expect(await migrateLegacyIfNeeded()).toBe(false)
    expect(upsertCalls).toBe(upsertsBefore)

    // A device without the hint (new device, cleared profile) probes as before and
    // finds the marker missing, so it migrates again.
    localStorage.removeItem(`nexow-migrated:${USER}`)
    await migrateLegacyIfNeeded()
    expect(upsertCalls).toBeGreaterThan(upsertsBefore)
    expect(cloudDoc('meta', 'migrated')).toBeDefined()
  })

  it('cloud-mode device wipe clears the local IndexedDB and never tombstones the cloud', async () => {
    // Regression pair: (1) in cloud mode the store seams dispatch to the cloud
    // driver, so wipeLocalData used to leave the device's IndexedDB — a migrated
    // legacy workspace, sealed connector credentials — fully intact after logout;
    // (2) the owned-localStorage sweep used to run unsuppressed, tombstoning every
    // settings doc into the outbox (deleting the account's prefs cloud-wide when a
    // flush snuck through). The wipe now forces the LOCAL driver under mirror
    // suppression: the device empties, the cloud is untouched.

    // A migrated legacy device: local-first stores still hold data…
    await importWidgetDb({ ...emptyDump(), widgets: [widgetRecordFixture('w-resident')] })
    localStorage.setItem(WORKSPACES_KEY, treeJson('s-res', 'w-resident'))
    localStorage.setItem('nexow-locale', 'es')
    // …while the session runs cloud mode with cloud-side docs that must survive.
    setStorageMode('cloud')
    peerUpsert([{ collection: 'settings', doc_id: 'nexow-locale', data: { v: 'es' } }])
    await hydrateFromCloud()
    const rowsBefore = cloudCollections()
    const upsertsBefore = upsertCalls

    await wipeLocalData()

    // The DEVICE is clean — verified through the LOCAL driver.
    setStorageMode('local')
    const dump = await exportWidgetDb()
    expect(dump.widgets).toEqual([])
    expect(localStorage.getItem(WORKSPACES_KEY)).toBeNull()
    expect(localStorage.getItem('nexow-locale')).toBeNull()
    // The CLOUD is untouched: nothing queued, nothing delivered, no tombstones.
    expect(pendingWrites()).toBe(0)
    expect(upsertCalls).toBe(upsertsBefore)
    expect(cloudCollections()).toEqual(rowsBefore)
    expect(cloudDoc('settings', 'nexow-locale')!.deleted).toBe(false)
  })

  it('logout wipe: the device is cleared; nexow-accounts, nexow-keyring and the device key survive', async () => {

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
    expect(localStorage.getItem('unrelated-key')).toBe('keep me')
    // The device key is the exception to the `nexow-sync-` sweep. It rides that
    // prefix but it is the BROWSER's id, not account state: minting a fresh one on
    // every sign-out made the next sign-in look like a device the account had never
    // seen, so every other device warned "New sign-in on a device you have not used
    // before" about a laptop its owner had just logged back into.
    expect(localStorage.getItem('nexow-sync-device')).toBe('device-1')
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

  // The boot pull runs as several CONCURRENT keyset scans, partitioned by collection
  // (everything but the lazy widget child collections). The hazard that buys is silent: a collection that falls
  // through the partition is not an error, it is a boot that quietly comes up
  // missing those docs — and 'meta' alone holds the migration marker, so losing it
  // would re-run the legacy migration on every boot. This asserts the partition is
  // exhaustive against the collection registry itself, so a NEW collection cannot be
  // added without being pulled.
  it('the split boot pull still fetches every collection that is not deferred', async () => {
    setStorageMode('cloud')
    const all = Object.keys(FLUSH_TIER_MS) as DocCollection[]
    peerUpsert(all.map((c) => ({ collection: c, doc_id: `probe-${c}`, data: { probe: c } })))

    const { rows } = await hydrateFromCloud()

    // Lazy = versions/chat/data: not pulled at boot, fetched per widget (~/sync/residency).
    const deferred = all.filter((c) => DEFERRED_HYDRATION_COLLECTIONS.includes(c) || LAZY_CHILD_COLLECTIONS.includes(c))
    const eager = all.filter((c) => !deferred.includes(c))
    expect(eager.length).toBeGreaterThan(15) // the registry, not a hand-written list
    for (const c of eager) expect([c, cacheHas(c, `probe-${c}`)]).toEqual([c, true])
    // ...and the deferred half is still deferred — the streams must not have widened
    // into "pull everything", which is the other way to make this test pass.
    for (const c of deferred) expect([c, cacheHas(c, `probe-${c}`)]).toEqual([c, false])
    expect(rows).toBe(eager.length)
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
