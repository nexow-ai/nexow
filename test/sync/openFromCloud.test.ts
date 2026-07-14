// @vitest-environment node
// openFromCloud — the surviving read half of the legacy credential vault, used by
// the one-time migration. Ported from the retired test/utils/credentials.test.ts.
import { describe, it, expect, vi, afterEach } from 'vitest'
import type { BackupBundle } from '~/backup'
import { openFromCloud } from '~/sync/credentials'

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
