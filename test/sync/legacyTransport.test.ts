// @vitest-environment node
// The surviving read-only remnants of the legacy snapshot-sync transport
// (app/sync/index.ts), kept for the one-time migration in migrateLegacy.ts.
// Ported from the retired test/utils/sync.test.ts.
import { describe, it, expect } from 'vitest'
import type { BackupBundle } from '~/backup'
import { bundleHasContent, isMissingStorageObject, fetchCloudBundle, type SyncMeta } from '~/sync'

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

const meta = (path: string | null): SyncMeta => ({
  revision: 1,
  updated_at: null,
  device_id: null,
  includes_secrets: false,
  storage_path: path,
  checksum: null,
  bundle_version: 1
})

/** Minimal Supabase client stand-in covering only the storage download path. */
function mockClient(download: (path: string) => { data: { text: () => Promise<string> } | null; error: unknown }) {
  return {
    storage: { from: () => ({ download: async (p: string) => download(p) }) }
  } as never
}

describe('bundleHasContent', () => {
  it('is false for a pristine bundle (settings alone do not count)', () => {
    expect(bundleHasContent(emptyBundle())).toBe(false)
    expect(bundleHasContent(emptyBundle({ local: { 'nexow-locale': 'es' } }))).toBe(false)
  })

  it('counts widgets, library, groups and connections as content', () => {
    const w = { widgetId: 'w1', name: 'w1', versions: [] } as never
    expect(bundleHasContent(emptyBundle({ widgets: { widgets: [w], logs: [], library: [], links: [], state: [], groups: [], usage: [] } }))).toBe(true)
    expect(bundleHasContent(emptyBundle({ connections: [{ id: 'c1' } as never] }))).toBe(true)
  })

  it('counts a sealed credentialRef as content (connections moved to the old vault)', () => {
    expect(bundleHasContent(emptyBundle({ credentialRef: 'vault-uuid' }))).toBe(true)
  })
})

describe('isMissingStorageObject', () => {
  it('matches the storage 404 shapes', () => {
    expect(isMissingStorageObject(new Error('Object not found'))).toBe(true)
    expect(isMissingStorageObject({ message: 'The resource was not found' })).toBe(true)
    expect(isMissingStorageObject('object not found')).toBe(true)
  })

  it('does not match unrelated errors', () => {
    expect(isMissingStorageObject(new Error('JWT expired'))).toBe(false)
    expect(isMissingStorageObject(null)).toBe(false)
  })
})

describe('fetchCloudBundle', () => {
  it('downloads and parses the snapshot the meta row points at', async () => {
    const bundle = emptyBundle({ connections: [{ id: 'c1' } as never] })
    const client = mockClient(() => ({ data: { text: async () => JSON.stringify(bundle) }, error: null }))
    const out = await fetchCloudBundle(client, meta('uid/1.json'))
    expect(out.connections).toHaveLength(1)
  })

  it('throws when there is no snapshot or the download fails', async () => {
    const client = mockClient(() => ({ data: null, error: { message: 'Object not found' } }))
    await expect(fetchCloudBundle(client, meta(null))).rejects.toThrow('No snapshot to fetch')
    await expect(fetchCloudBundle(client, meta('uid/1.json'))).rejects.toThrow('Object not found')
  })

  it('applies the unseal transform before returning', async () => {
    const bundle = emptyBundle({ credentialRef: 'ref-1' })
    const client = mockClient(() => ({ data: { text: async () => JSON.stringify(bundle) }, error: null }))
    const out = await fetchCloudBundle(client, meta('uid/1.json'), {
      unseal: async (b) => ({ ...b, credentialRef: undefined, secrets: [{ name: 'anthropic', value: 'sk' }] })
    })
    expect(out.credentialRef).toBeUndefined()
    expect(out.secrets).toHaveLength(1)
  })
})
