// @vitest-environment node
//
// The cloud-mode hole App Lock has to plug.
//
// In cloud mode the BYOK key and connection credentials come from the SERVER
// vault, authenticated by the session cookie — no device key is involved, so
// none of deviceVault's PIN gating applies on that path. Without an explicit
// check, a locked app would happily re-fetch plaintext keys and re-fill the very
// cache locking just cleared.
//
// The check must REFUSE, never await the unlock gate: boot reads secrets and
// lists connections through these same functions, and the lock UI only exists
// inside the app tree — a blocking read would hang the app before the keypad
// could render.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  createWrappedActiveKey,
  lockVault,
  isVaultLockedSync,
  __resetDeviceVaultForTests
} from '~/utils/security/deviceVault'
import { attemptUnlock } from '~/utils/security/appLock'

const { hydrateMock, peekMock } = vi.hoisted(() => ({
  hydrateMock: vi.fn(async () => {}),
  peekMock: vi.fn(() => 'sk-from-server')
}))

vi.mock('~/sync/mode', () => ({ isCloudMode: () => true }))

vi.mock('~/sync/vaultCache', () => ({
  hydrateVaultCache: hydrateMock,
  vaultCachePeek: peekMock,
  vaultCacheEntries: vi.fn(() => [['anthropic', 'sk-from-server']]),
  vaultCacheSet: vi.fn(async () => {}),
  vaultCacheDelete: vi.fn(async () => {}),
  resetVaultSecretsCache: vi.fn(),
  surfaceVaultError: vi.fn()
}))

const { getSecret, exportSecrets } = await import('~/utils/persistence/settingsDb')

beforeEach(() => {
  __resetDeviceVaultForTests(1000)
  hydrateMock.mockClear()
  peekMock.mockClear()
})

describe('cloud-mode secret reads under App Lock', () => {
  it('serve normally while unlocked', async () => {
    expect(await getSecret('anthropic')).toBe('sk-from-server')
    expect(hydrateMock).toHaveBeenCalled()
  })

  it('refuse — without touching the network — while locked', async () => {
    await createWrappedActiveKey('1234')
    await lockVault()
    expect(isVaultLockedSync()).toBe(true)
    hydrateMock.mockClear()

    // Absent, not "wait for the PIN": returning a pending promise here would
    // deadlock boot, which reads the BYOK key before the glass can render.
    await expect(getSecret('anthropic')).resolves.toBeUndefined()
    expect(hydrateMock).not.toHaveBeenCalled()

    // Export is the path that hands plaintext straight out — it aborts LOUDLY
    // rather than quietly reporting "no secrets" into a backup file.
    await expect(exportSecrets()).rejects.toThrow(/locked/i)
    expect(hydrateMock).not.toHaveBeenCalled()
  })

  it('serve again once the PIN is entered', async () => {
    await createWrappedActiveKey('1234')
    await lockVault()
    expect((await attemptUnlock('1234')).ok).toBe(true)
    expect(isVaultLockedSync()).toBe(false)
    expect(await getSecret('anthropic')).toBe('sk-from-server')
  })

  it('a wrong PIN leaves the reads refused', async () => {
    await createWrappedActiveKey('1234')
    await lockVault()
    expect((await attemptUnlock('9999')).ok).toBe(false)
    expect(isVaultLockedSync()).toBe(true)
    await expect(getSecret('anthropic')).resolves.toBeUndefined()
  })
})
