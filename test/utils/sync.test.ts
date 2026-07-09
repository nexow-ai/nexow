// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { BackupBundle } from '~/backup'
import {
  bundleChecksum,
  bundleHasContent,
  bundleHasSyncableState,
  isMissingStorageObject,
  pushSnapshot,
  pullSnapshot,
  type SyncMeta
} from '~/sync'

function emptyBundle(overrides: Partial<BackupBundle> = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: [],
    ...overrides
  }
}

/** Minimal Supabase client stand-in covering only what sync/index.ts touches. */
function mockClient(opts: {
  uploadError?: string
  rpc?: (fn: string, args: unknown) => { data: unknown; error: unknown }
  download?: (path: string) => { data: { text: () => Promise<string> } | null; error: unknown }
  /** The `user_sync.storage_path` the conflict-cleanup guard reads. `undefined` → no row. */
  liveStoragePath?: string | null
  /** Force the metadata read to throw (offline / RLS), exercising the safe-keep path. */
  metaReadThrows?: boolean
}) {
  const removed: string[] = []
  const uploaded: string[] = []
  const client = {
    storage: {
      from: () => ({
        upload: async (path: string) => {
          uploaded.push(path)
          return { error: opts.uploadError ? { message: opts.uploadError } : null }
        },
        remove: async (paths: string[]) => {
          removed.push(...paths)
          return { data: null, error: null }
        },
        download: async (path: string) =>
          opts.download ? opts.download(path) : { data: null, error: { message: 'not found' } }
      })
    },
    // removeUploadIfOrphan reads user_sync via from().select().eq().maybeSingle().
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (opts.metaReadThrows) throw new Error('offline')
            return { data: opts.liveStoragePath === undefined ? null : { storage_path: opts.liveStoragePath }, error: null }
          }
        })
      })
    }),
    rpc: async (fn: string, args: unknown) => (opts.rpc ? opts.rpc(fn, args) : { data: null, error: null })
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: client as any, removed, uploaded }
}

describe('bundleChecksum', () => {
  it('is stable for identical content and ignores exportedAt', async () => {
    const a = await bundleChecksum(emptyBundle({ exportedAt: 1 }))
    const b = await bundleChecksum(emptyBundle({ exportedAt: 999 }))
    expect(a).toBe(b)
  })
  it('changes when content changes', async () => {
    const a = await bundleChecksum(emptyBundle())
    const b = await bundleChecksum(emptyBundle({ local: { 'nexow:x': '1' } }))
    expect(a).not.toBe(b)
  })
})

describe('bundleHasContent', () => {
  it('is false for a fresh/empty bundle', () => {
    expect(bundleHasContent(emptyBundle())).toBe(false)
  })
  it('is true when there are widgets or connections', () => {
    expect(bundleHasContent(emptyBundle({ widgets: { ...emptyBundle().widgets, widgets: [{ widgetId: 'w' } as never] } }))).toBe(true)
    expect(bundleHasContent(emptyBundle({ connections: [{ id: 'c' } as never] }))).toBe(true)
  })
  it('is true for a SEALED snapshot whose connections moved into the vault (ref set)', () => {
    // A cloud snapshot with connections has them replaced by a credentialRef; it must
    // still count as content so the pull-refuse guard doesn't reject it as empty.
    expect(bundleHasContent(emptyBundle({ connections: [], credentialRef: 'vault-uuid' }))).toBe(true)
  })
})

describe('bundleHasSyncableState', () => {
  it('is false for a fully empty bundle (no content, no settings)', () => {
    expect(bundleHasSyncableState(emptyBundle())).toBe(false)
  })
  it('is true for settings-only state that bundleHasContent ignores', () => {
    const settingsOnly = emptyBundle({ local: { 'nexow-appearance': '{}' } })
    expect(bundleHasContent(settingsOnly)).toBe(false)
    expect(bundleHasSyncableState(settingsOnly)).toBe(true)
  })
  it('is true whenever there is real content', () => {
    expect(
      bundleHasSyncableState(emptyBundle({ widgets: { ...emptyBundle().widgets, widgets: [{ widgetId: 'w' } as never] } }))
    ).toBe(true)
  })
})

describe('pushSnapshot', () => {
  const base = { userId: 'u', includeSecrets: false, deviceId: 'dev', bundle: emptyBundle(), checksum: 'sum' }

  it('uploads to the next revision path and returns the new revision on success', async () => {
    const { client, removed } = mockClient({ rpc: () => ({ data: 5, error: null }) })
    const res = await pushSnapshot({ client, expectedRevision: 4, ...base })
    expect(res).toMatchObject({ ok: true, revision: 5, path: 'u/5.json' })
    // The prior revision's object is pruned.
    expect(removed).toContain('u/4.json')
  })

  it('treats a NULL rpc result as a conflict and cleans up a genuinely orphaned upload', async () => {
    // Server jumped ahead (points elsewhere) → our upload is a true orphan → remove it.
    const { client, removed, uploaded } = mockClient({ rpc: () => ({ data: null, error: null }), liveStoragePath: 'u/3.json' })
    const res = await pushSnapshot({ client, expectedRevision: 0, ...base })
    expect(res).toEqual({ ok: false, conflict: true })
    expect(uploaded).toContain('u/1.json')
    expect(removed).toContain('u/1.json')
  })

  it('does NOT delete the uploaded object when a same-revision peer committed that exact path', async () => {
    // The CAS winner's live snapshot lives at OUR path (both computed u/1.json). Deleting
    // it would dangle user_sync.storage_path → the recurring "Object not found".
    const { client, removed } = mockClient({ rpc: () => ({ data: null, error: null }), liveStoragePath: 'u/1.json' })
    const res = await pushSnapshot({ client, expectedRevision: 0, ...base })
    expect(res).toEqual({ ok: false, conflict: true })
    expect(removed).not.toContain('u/1.json')
  })

  it('keeps the uploaded object when the ownership check cannot be made', async () => {
    // Can't confirm whether a peer owns the path (offline/RLS) → err safe and keep it.
    const { client, removed } = mockClient({ rpc: () => ({ data: null, error: null }), metaReadThrows: true })
    const res = await pushSnapshot({ client, expectedRevision: 0, ...base })
    expect(res).toEqual({ ok: false, conflict: true })
    expect(removed).not.toContain('u/1.json')
  })

  it('fails without calling the CAS when the upload errors', async () => {
    let rpcCalled = false
    const { client } = mockClient({ uploadError: 'quota', rpc: () => { rpcCalled = true; return { data: 1, error: null } } })
    const res = await pushSnapshot({ client, expectedRevision: 0, ...base })
    expect(res).toMatchObject({ ok: false, conflict: false, error: 'quota' })
    expect(rpcCalled).toBe(false)
  })
})

describe('pullSnapshot', () => {
  const meta: SyncMeta = {
    revision: 3,
    updated_at: null,
    device_id: null,
    includes_secrets: false,
    storage_path: 'u/3.json',
    checksum: 'sum',
    bundle_version: 1
  }

  it('downloads and imports the referenced snapshot', async () => {
    const text = JSON.stringify(emptyBundle())
    const { client } = mockClient({ download: () => ({ data: { text: async () => text }, error: null }) })
    const res = await pullSnapshot(client, meta)
    expect(res).toEqual({ ok: true })
  })

  it('returns an error when there is no snapshot path', async () => {
    const { client } = mockClient({})
    const res = await pullSnapshot(client, { ...meta, storage_path: null })
    expect(res).toMatchObject({ ok: false })
  })

  it('returns an error when the download fails', async () => {
    const { client } = mockClient({ download: () => ({ data: null, error: { message: 'gone' } }) })
    const res = await pullSnapshot(client, meta)
    expect(res).toMatchObject({ ok: false, error: 'gone' })
  })

  it('flags a missing storage object instead of a generic download error', async () => {
    const { client } = mockClient({
      download: () => ({ data: null, error: { message: 'Object not found' } })
    })
    const res = await pullSnapshot(client, meta)
    expect(res).toMatchObject({ ok: false, missingObject: true, error: 'Object not found' })
  })

  it('refuses an EMPTY remote snapshot when refuseEmpty is set (guards against a wipe)', async () => {
    const text = JSON.stringify(emptyBundle())
    const { client } = mockClient({ download: () => ({ data: { text: async () => text }, error: null }) })
    const res = await pullSnapshot(client, meta, { refuseEmpty: true })
    expect(res).toMatchObject({ ok: false, refusedEmpty: true })
  })

  it('still imports a NON-empty remote snapshot with refuseEmpty set', async () => {
    const full = emptyBundle({ widgets: { ...emptyBundle().widgets, widgets: [{ widgetId: 'w' } as never] } })
    const text = JSON.stringify(full)
    const { client } = mockClient({ download: () => ({ data: { text: async () => text }, error: null }) })
    const res = await pullSnapshot(client, meta, { refuseEmpty: true })
    expect(res).toEqual({ ok: true })
  })
})

describe('isMissingStorageObject', () => {
  it('detects Supabase Storage not-found messages', () => {
    expect(isMissingStorageObject({ message: 'Object not found' })).toBe(true)
    expect(isMissingStorageObject(new Error('not found'))).toBe(true)
  })
  it('does not treat unrelated errors as missing objects', () => {
    expect(isMissingStorageObject({ message: 'quota exceeded' })).toBe(false)
  })
})
