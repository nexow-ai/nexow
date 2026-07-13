// END-TO-END sign-in merge.
//
// This drives the REAL useSync().onSignIn() — the real reconcile → openMerge → autoConverge →
// commitMerge path — against the REAL backup layer (exportBundle / importBundle), REAL
// IndexedDB (fake-indexeddb) and REAL localStorage (happy-dom). The only substitute is the
// Supabase transport, reimplemented here with the same semantics the server has: a private
// object store plus a compare-and-swap `sync_push` that returns NULL on a revision miss.
// (The deployed RPC was probed separately and accepts exactly the arguments the client sends.)
//
// It exists to answer the two things every previous test took on faith:
//   1. does signing in with local work, against an account that already has cloud data,
//      actually merge — WITHOUT the "Merge changes" modal?
//   2. does anything get destroyed on the way?

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { BackupBundle } from '~/backup'
import { exportBundle, importBundle } from '~/backup'
import { bundleChecksum } from '~/sync'
import * as syncState from '~/sync/state'
import { clearBaseline } from '~/sync/baseline'

// ---- an in-memory Supabase with the real CAS semantics ----------------------

const h = vi.hoisted(() => {
  const USER = 'user-1'
  const objects = new Map<string, string>()
  let row: {
    revision: number
    checksum: string | null
    storage_path: string | null
    device_id: string | null
    includes_secrets: boolean
    bundle_version: number | null
    updated_at: string | null
  } | null = null

  const client = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER }, access_token: 'a', refresh_token: 'r', expires_at: 9_999_999_999 } }, error: null }
      },
      async refreshSession() {
        return { data: { session: { user: { id: USER } } }, error: null }
      }
    },
    storage: {
      from() {
        return {
          async upload(path: string, blob: Blob) {
            objects.set(path, await blob.text())
            return { error: null }
          },
          async download(path: string) {
            const text = objects.get(path)
            if (text == null) return { data: null, error: { message: 'Object not found' } }
            return { data: { text: async () => text }, error: null }
          },
          async remove(paths: string[]) {
            for (const p of paths) objects.delete(p)
            return { error: null }
          },
          async list() {
            return { data: [...objects.keys()].map((name) => ({ name })), error: null }
          }
        }
      }
    },
    // sync_push: compare-and-swap. Returns the new revision, or NULL on a miss — exactly what
    // supabase/migrations/0004_user_sync.sql + 0032 do.
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn !== 'sync_push') return { data: null, error: { message: `unknown rpc ${fn}` } }
      const current = row?.revision ?? 0
      if (args.p_expected !== current) return { data: null, error: null } // CAS miss
      // The server's anti-wipe backstop: never let a content-less snapshot replace a populated one.
      if (args.p_has_content === false && row && row.revision > 0) return { data: null, error: null }
      row = {
        revision: current + 1,
        checksum: args.p_checksum as string,
        storage_path: args.p_path as string,
        device_id: args.p_device as string,
        includes_secrets: !!args.p_includes_secrets,
        bundle_version: args.p_bundle_version as number,
        updated_at: new Date(0).toISOString()
      }
      return { data: row.revision, error: null }
    },
    from(table: string) {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        delete: () => q,
        async maybeSingle() {
          if (table !== 'user_sync') return { data: null, error: null }
          return { data: row ? { user_id: USER, ...row } : null, error: null }
        },
        then: (r: (v: { data: unknown[]; error: null }) => void) => r({ data: [], error: null })
      }
      return q
    }
  }

  return {
    USER,
    client,
    objects,
    user: { value: { sub: USER, id: USER } },
    notices: [] as { level: string; title: string }[],
    /** Seed the cloud directly, as if a peer device had pushed. */
    async seed(bundle: BackupBundle, checksum: string) {
      const path = `${USER}/1-seed.json`
      objects.set(path, JSON.stringify(bundle))
      row = {
        revision: 1,
        checksum,
        storage_path: path,
        device_id: 'peer',
        includes_secrets: false,
        bundle_version: 1,
        updated_at: new Date(0).toISOString()
      }
    },
    cloudRow: () => row,
    async cloudBundle(): Promise<BackupBundle> {
      return JSON.parse(objects.get(row!.storage_path!)!) as BackupBundle
    },
    reset() {
      objects.clear()
      row = null
      h.notices.length = 0
    }
  }
})

mockNuxtImport('useSupabaseClient', () => () => h.client)
mockNuxtImport('useSupabaseUser', () => () => h.user)

vi.mock('~/utils/notify', () => ({
  notify: (n: { level: string; title: string }) => h.notices.push(n),
  registerNotifySink: () => {}
}))

// The in-memory singleton refresh after a merge. Its job (re-reading Vue state from storage) is
// orthogonal to what this test asserts — we check STORAGE, which is the source of truth — and it
// is already exercised by the account-switch suite. Stubbing it keeps this test about sync.
vi.mock('~/composables/account/rehydrateWorkspace', () => ({
  rehydrateWorkspace: vi.fn(async () => {}),
  useWorkspaceSession: () => ({ revision: { value: 0 }, bump: () => {} })
}))

// ---- fixtures ---------------------------------------------------------------

const WS_KEY = 'nexow:workspaces:v1'

/** A workspace tree with one screen carrying one widget. */
function tree(screenId: string, widgetId: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    workspaces: [{ id: 'ws1', name: 'Workspace 1', dashboards: [{ id: screenId, name: screenId, widgets: [{ id: widgetId }], groups: [] }] }]
  })
}

function widgetRecord(widgetId: string) {
  return { widgetId, versions: [{ id: `v-${widgetId}`, code: '//', createdAt: 0 }], activeVersionId: `v-${widgetId}` }
}

/** Build the bundle a peer device would have pushed. */
function cloudSide(): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: { [WS_KEY]: tree('cloud-screen', 'w-cloud'), 'nexow-locale': 'es' },
    widgets: { widgets: [widgetRecord('w-cloud')], logs: [], library: [], links: [], state: [], groups: [], usage: [], thumbnails: [] },
    connections: [],
    secrets: []
  } as unknown as BackupBundle
}

/** Put this device into the state of someone who worked before signing in. */
async function seedLocalDevice() {
  const { importWidgetDb } = await import('~/widgets/db')
  await importWidgetDb({
    widgets: [widgetRecord('w-local')],
    logs: [],
    library: [],
    links: [],
    state: [],
    groups: [],
    usage: []
  } as never)
  localStorage.setItem(WS_KEY, tree('local-screen', 'w-local'))
  localStorage.setItem('nexow-theme', 'dark')
}

function parseTree(json: string) {
  return JSON.parse(json) as { workspaces: { dashboards: { id: string; widgets: { id: string }[] }[] }[] }
}

beforeEach(async () => {
  h.reset()
  localStorage.clear()
  sessionStorage.clear()
  // useSync is a module-level singleton by design (one device, one baseline). Reset it between
  // scenarios so each test boots a genuinely fresh device rather than inheriting the last one's.
  syncState.resetRuntimeState()
  syncState.setBusy(false)
  syncState.setLocalState(0, null)
  syncState.setSyncAccount(null)
  syncState.recoveries.value = []
  clearBaseline()
  // Wipe the widget DB.
  await importBundle({
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: true,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  } as unknown as BackupBundle)
  localStorage.clear()
})

describe('signing in with local work, against an account that already has cloud data', () => {
  it('MERGES SILENTLY — no modal, both sides survive, cloud advances', async () => {
    // The cloud already holds a screen + widget from another device.
    const cloud = cloudSide()
    await h.seed(cloud, await bundleChecksum(cloud))

    // This device has its own screen + widget, and has never synced (no baseline) — which is
    // exactly the state that used to raise "Merge changes: 3 areas changed on both sides".
    await seedLocalDevice()

    const sync = useSync()
    await sync.onSignIn()

    // 1. THE MODAL IS GONE.
    expect(sync.merge.value).toBeNull()
    expect(sync.status.value).not.toBe('reconcile')
    expect(sync.status.value).not.toBe('error')

    // 2. Both devices' screens survived — the union, not a winner.
    const merged = parseTree(localStorage.getItem(WS_KEY)!)
    const screens = merged.workspaces[0]!.dashboards.map((d) => d.id).sort()
    expect(screens).toEqual(['cloud-screen', 'local-screen'])

    // 3. Both widgets survived, in the real widget DB.
    const after = await exportBundle({ includeSecrets: false })
    const ids = (after.widgets.widgets as { widgetId: string }[]).map((w) => w.widgetId).sort()
    expect(ids).toEqual(['w-cloud', 'w-local'])

    // 4. The cloud's settings key came across; this device's own key was kept.
    expect(localStorage.getItem('nexow-locale')).toBe('es')
    expect(localStorage.getItem('nexow-theme')).toBe('dark')

    // 5. The merge was actually PUSHED — the cloud moved 1 → 2 and now holds both widgets.
    expect(h.cloudRow()!.revision).toBe(2)
    const uploaded = await h.cloudBundle()
    const cloudIds = (uploaded.widgets.widgets as { widgetId: string }[]).map((w) => w.widgetId).sort()
    expect(cloudIds).toEqual(['w-cloud', 'w-local'])

    // 6. And the user was told, once, briefly.
    expect(h.notices.filter((n) => n.level === 'error')).toEqual([])
    expect(h.notices.some((n) => n.title === 'Synced')).toBe(true)
  })

  it('settles: a second sign-in on the merged device is a silent no-op', async () => {
    const cloud = cloudSide()
    await h.seed(cloud, await bundleChecksum(cloud))
    await seedLocalDevice()

    const sync = useSync()
    await sync.onSignIn() // merges → revision 2
    h.notices.length = 0

    await sync.onSignIn() // boot again

    // No modal, no error, and crucially NO redundant push — the baseline holds.
    expect(sync.merge.value).toBeNull()
    expect(sync.status.value).toBe('idle')
    expect(h.cloudRow()!.revision).toBe(2) // did NOT climb to 3
    expect(h.notices.filter((n) => n.level === 'error')).toEqual([])
  })
})

describe('the empty-cloud and empty-local ends still behave', () => {
  it('an empty cloud + local work → asks before seeding (scenario 1), never silently uploads', async () => {
    await seedLocalDevice() // work on this device, cloud is untouched

    const sync = useSync()
    await sync.onSignIn()

    expect(sync.establish.value).not.toBeNull() // the confirm modal, not a silent push
    expect(h.cloudRow()).toBeNull() // nothing uploaded yet

    await sync.confirmEstablish()
    expect(h.cloudRow()!.revision).toBe(1)
  })

  it('an empty device + populated cloud → adopts it without a prompt', async () => {
    const cloud = cloudSide()
    await h.seed(cloud, await bundleChecksum(cloud))
    // local stays empty

    const sync = useSync()
    await sync.onSignIn()

    expect(sync.merge.value).toBeNull()
    expect(sync.establish.value).toBeNull()
    const after = await exportBundle({ includeSecrets: false })
    expect((after.widgets.widgets as { widgetId: string }[]).map((w) => w.widgetId)).toEqual(['w-cloud'])
  })
})
