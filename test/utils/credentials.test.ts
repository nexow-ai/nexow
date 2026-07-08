// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import type { BackupBundle } from '~/backup'
import { sealForCloud, openFromCloud } from '~/sync/credentials'

function bundle(overrides: Partial<BackupBundle> = {}): BackupBundle {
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

/** Stub the auto-imported global $fetch used by app/sync/credentials.ts. */
function stubFetch(impl: (url: string, opts: { body: unknown }) => unknown) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(globalThis as any).$fetch = vi.fn(impl)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (globalThis as any).$fetch as ReturnType<typeof vi.fn>
}

afterEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  delete (globalThis as any).$fetch
})

const conn = { id: 'c1', venueId: 'binance', credentials: { apiKey: 'k' } } as never

describe('sealForCloud', () => {
  it('is a no-op (no ref, no call) when secrets are disabled', async () => {
    const f = stubFetch(() => ({ ref: 'x' }))
    const out = await sealForCloud(bundle({ includesSecrets: false, connections: [conn] }))
    expect(out.credentialRef).toBeUndefined()
    expect(out.connections).toEqual([])
    expect(f).not.toHaveBeenCalled()
  })

  it('is a no-op when secrets are enabled but there is nothing to seal', async () => {
    const f = stubFetch(() => ({ ref: 'x' }))
    const out = await sealForCloud(bundle({ includesSecrets: true }))
    expect(out.credentialRef).toBeUndefined()
    expect(f).not.toHaveBeenCalled()
  })

  it('seals credentials into the vault and replaces them with a ref', async () => {
    const f = stubFetch(() => ({ ref: 'vault-uuid' }))
    const out = await sealForCloud(bundle({ includesSecrets: true, connections: [conn], secrets: [{ name: 'anthropic', value: 'sk' }] }))
    expect(f).toHaveBeenCalledWith('/api/sync/credentials/seal', expect.objectContaining({ method: 'POST' }))
    // Sent the plaintext payload up…
    const body = f.mock.calls[0]![1].body as { payload: { connections: unknown[]; secrets: unknown[] } }
    expect(body.payload.connections).toHaveLength(1)
    expect(body.payload.secrets).toHaveLength(1)
    // …and stripped it from the uploaded bundle, leaving only the ref.
    expect(out.credentialRef).toBe('vault-uuid')
    expect(out.connections).toEqual([])
    expect(out.secrets).toEqual([])
  })

  it('propagates a seal failure (never falls back to plaintext)', async () => {
    stubFetch(() => { throw new Error('503') })
    await expect(sealForCloud(bundle({ includesSecrets: true, connections: [conn] }))).rejects.toThrow('503')
  })
})

describe('openFromCloud', () => {
  it('is a no-op when there is no ref', async () => {
    const f = stubFetch(() => ({ payload: {} }))
    const b = bundle({ includesSecrets: true })
    expect(await openFromCloud(b)).toBe(b)
    expect(f).not.toHaveBeenCalled()
  })

  it('exchanges a ref for the decrypted credentials', async () => {
    const f = stubFetch(() => ({ payload: { connections: [conn], secrets: [{ name: 'anthropic', value: 'sk' }] } }))
    const out = await openFromCloud(bundle({ includesSecrets: true, credentialRef: 'vault-uuid' }))
    expect(f).toHaveBeenCalledWith('/api/sync/credentials/open', expect.objectContaining({ method: 'POST' }))
    expect(out.credentialRef).toBeUndefined()
    expect(out.connections).toHaveLength(1)
    expect(out.secrets).toHaveLength(1)
  })

  it('on failure leaves local credentials untouched (includesSecrets:false, no wipe)', async () => {
    stubFetch(() => { throw new Error('gone') })
    const out = await openFromCloud(bundle({ includesSecrets: true, credentialRef: 'missing' }))
    // includesSecrets:false → importBundle skips connections/secrets entirely.
    expect(out.includesSecrets).toBe(false)
    expect(out.connections).toEqual([])
    expect(out.credentialRef).toBeUndefined()
  })
})
