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
  /** Objects the folder GC (pruneSupersededSnapshots) sees when it lists `<uid>/`. */
  listing?: { name: string }[]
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
          opts.download ? opts.download(path) : { data: null, error: { message: 'not found' } },
        list: async () => ({ data: opts.listing ?? [], error: null })
      })
    },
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

  it('changes when a durable settings key changes', async () => {
    const a = await bundleChecksum(emptyBundle())
    const b = await bundleChecksum(emptyBundle({ local: { 'nexow-theme': 'dark' } }))
    expect(a).not.toBe(b)
  })

  it('changes when a durable layout key changes', async () => {
    const a = await bundleChecksum(emptyBundle({ local: { 'nexow:dashboards:v2': '[]' } }))
    const b = await bundleChecksum(emptyBundle({ local: { 'nexow:dashboards:v2': '[{"id":"d1"}]' } }))
    expect(a).not.toBe(b)
  })

  it('changes when a widget is added', async () => {
    const base = emptyBundle()
    const a = await bundleChecksum(base)
    const b = await bundleChecksum(
      emptyBundle({ widgets: { ...base.widgets, widgets: [{ widgetId: 'w1' } as never] } })
    )
    expect(a).not.toBe(b)
  })

  // The idle-device invariant. Everything below RIDES the bundle to other devices but is
  // NOT an edit: if any of it moved the fingerprint, a device sitting untouched would
  // re-hash on every boot — reading as permanently "unsaved", re-uploading on the 20s
  // autosave, missing the `adopt` fast-path, and (once a peer had pushed) routing to
  // 'prompt': the merge sheet on every login. This must draw the same line as
  // domainHashes, so both defer to classifyLocalKey.
  describe('an idle device does not re-fingerprint', () => {
    it('ignores widget runtime telemetry (logs / state / usage / thumbnails)', async () => {
      const base = emptyBundle()
      const a = await bundleChecksum(base)
      const b = await bundleChecksum(
        emptyBundle({
          widgets: {
            ...base.widgets,
            logs: [{ widgetId: 'w1', line: 'polled a feed' } as never],
            state: [{ widgetId: 'w1', state: { cursor: 42 } } as never],
            usage: [{ widgetId: 'w1', tokens: 1234 } as never],
            thumbnails: [{ widgetId: 'w1', png: 'data:...' } as never]
          } as never
        })
      )
      expect(b).toBe(a)
    })

    it('ignores ephemeral device chrome (welcome dismissal, selected connector/thread)', async () => {
      const a = await bundleChecksum(emptyBundle())
      const b = await bundleChecksum(
        emptyBundle({
          local: {
            'nexow-welcome-seen': 'true',
            'nexow-connectors-selected': 'binance',
            'nexow-copilot-active': 'thread-7'
          }
        })
      )
      expect(b).toBe(a)
    })

    it('ignores ephemeral chrome even alongside durable settings', async () => {
      const a = await bundleChecksum(emptyBundle({ local: { 'nexow-theme': 'dark' } }))
      const b = await bundleChecksum(
        emptyBundle({ local: { 'nexow-theme': 'dark', 'nexow-welcome-seen': 'true' } })
      )
      expect(b).toBe(a)
    })

    // Two devices holding the same content but different local chrome must agree, or the
    // `adopt` fast-path (meta.checksum === localChecksum) never fires between them.
    it('agrees across two devices whose only difference is chrome', async () => {
      const deviceA = await bundleChecksum(
        emptyBundle({ local: { 'nexow-theme': 'dark', 'nexow-welcome-seen': 'true' } })
      )
      const deviceB = await bundleChecksum(
        emptyBundle({ local: { 'nexow-theme': 'dark', 'nexow-connectors-selected': 'kraken' } })
      )
      expect(deviceB).toBe(deviceA)
    })
  })

  // The other half of the invariant. bundleChecksum now defers to classifyLocalKey, so a
  // real preference misfiled as `ephemeral` would silently STOP SYNCING: it would no
  // longer count as an edit, so it would never mark the device dirty and never push.
  // These two were misfiled exactly that way.
  describe('a real preference still counts as an edit', () => {
    it('syncs the cascade-resize behavior toggle', async () => {
      const a = await bundleChecksum(emptyBundle({ local: { 'nexow-resize-neighbors': 'true' } }))
      const b = await bundleChecksum(emptyBundle({ local: { 'nexow-resize-neighbors': 'false' } }))
      expect(a).not.toBe(b)
    })

    it('syncs the copilot CRT skin toggle', async () => {
      const a = await bundleChecksum(emptyBundle({ local: { 'nexow-copilot-crt': 'true' } }))
      const b = await bundleChecksum(emptyBundle({ local: { 'nexow-copilot-crt': 'false' } }))
      expect(a).not.toBe(b)
    })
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

  it('uploads to a UNIQUE next-revision path and returns the new revision on success', async () => {
    const { client, uploaded } = mockClient({ rpc: () => ({ data: 5, error: null }) })
    const res = await pushSnapshot({ client, expectedRevision: 4, ...base })
    // Path carries the revision but a random suffix, so two racing pushes never collide.
    expect(res).toMatchObject({ ok: true, revision: 5, path: expect.stringMatching(/^u\/5-[0-9a-f-]+\.json$/) })
    expect(uploaded).toEqual([expect.stringMatching(/^u\/5-[0-9a-f-]+\.json$/)])
  })

  it('on success prunes only revisions STRICTLY BELOW the committed one (keeps live + newer)', async () => {
    const { client, removed } = mockClient({
      rpc: () => ({ data: 5, error: null }),
      // Older revisions, a legacy deterministic file, the freshly-committed rev, and a peer's
      // newer rev the GC must NOT touch.
      listing: [{ name: '3-a.json' }, { name: '4.json' }, { name: '5-live.json' }, { name: '6-peer.json' }]
    })
    await pushSnapshot({ client, expectedRevision: 4, ...base })
    // rev 5 (live) and rev 6 (peer, newer) are preserved; everything below 5 is pruned.
    expect(removed).toEqual(['u/3-a.json', 'u/4.json'])
  })

  it('treats a NULL rpc result as a conflict and removes ONLY its own unique upload', async () => {
    const { client, removed, uploaded } = mockClient({ rpc: () => ({ data: null, error: null }) })
    const res = await pushSnapshot({ client, expectedRevision: 0, ...base })
    expect(res).toEqual({ ok: false, conflict: true })
    // Uploaded exactly one object and removed exactly that one — never a peer's.
    expect(uploaded).toHaveLength(1)
    expect(removed).toEqual([uploaded[0]])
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
