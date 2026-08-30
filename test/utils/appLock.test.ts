// @vitest-environment node
//
// App Lock: the 4-digit PIN that PIN-wraps the device vault key (deviceVault key
// registry + utils/security/appLock orchestration).
//
// Store-module DB handles are cached per module while test/setup.ts swaps the
// IndexedDB factory per test, so — like atRestEncryption.test.ts — everything
// that touches the settings/connections/accounts/recovery stores lives in ONE
// end-to-end test that is their first and only toucher. The pure-registry tests
// use __resetDeviceVaultForTests() to re-open the keyring against each test's
// fresh factory (and to cheapen the KDF: 4-digit UX needs 800k iterations, tests
// don't).

import { describe, it, expect, beforeEach } from 'vitest'
import { openDB } from 'idb'
import {
  sealSecret,
  openSecret,
  isSealed,
  VaultLockedError,
  createWrappedActiveKey,
  lockVault,
  vaultLocked,
  __resetDeviceVaultForTests,
  type SealedValue,
  type VaultMeta
} from '~/utils/security/deviceVault'
import {
  enableAppLock,
  disableAppLock,
  changeAppLockPin,
  attemptUnlock,
  wipeAppLock,
  appLockState,
  applyUnlockSkip,
  setSkipLockMs,
  clearUnlockSkip,
  cooldownFor
} from '~/utils/security/appLock'
import { armVaultGateIfLocked, persistSessionUnlock } from '~/utils/security/deviceVault'
import { getSecret, setSecret } from '~/utils/persistence/settingsDb'
import { saveConnection, listConnections } from '~/connections/connectionDb'
import { setSealedSession, getSealedSession } from '~/accounts/db'
import { saveRecoverySnapshot, listRecoverySnapshots, openRecoveryBundle } from '~/backup/recovery'
import type { BackupBundle } from '~/backup'
import type { Connection } from '~/connections/connectionTypes'

const TEST_ITERS = 1000

/** The raw keyring, as an attacker with the IndexedDB file would see it. */
async function rawKeyring(): Promise<{ meta: VaultMeta | undefined; rows: Map<string, unknown> }> {
  const db = await openDB('nexow-keyring', 1, {
    upgrade(d) {
      if (!d.objectStoreNames.contains('keys')) d.createObjectStore('keys')
    }
  })
  const rows = new Map<string, unknown>()
  for (const k of await db.getAllKeys('keys')) rows.set(String(k), await db.get('keys', k))
  db.close()
  const meta = rows.get('vault-meta') as VaultMeta | undefined
  rows.delete('vault-meta')
  return { meta, rows }
}

/** Assert a promise is still pending after a beat (the locked-vault read gate). */
async function stillPending(p: Promise<unknown>): Promise<boolean> {
  const marker = Symbol('pending')
  const winner = await Promise.race([p, new Promise((r) => setTimeout(() => r(marker), 60))])
  return winner === marker
}

describe('deviceVault key registry + unlock gate', () => {
  beforeEach(() => __resetDeviceVaultForTests(TEST_ITERS))

  it('locking gates reads until the right PIN and fails writes fast', async () => {
    await createWrappedActiveKey('1234')
    const sealed = await sealSecret('s3cret-value')
    expect(isSealed(sealed)).toBe(true)
    expect(sealed.k).toMatch(/^dk-/)

    await lockVault()
    expect(await vaultLocked()).toBe(true)

    // Writers fail fast; readers queue on the gate.
    await expect(sealSecret('nope')).rejects.toBeInstanceOf(VaultLockedError)
    const pending = openSecret(sealed)
    expect(await stillPending(pending)).toBe(true)

    // A wrong PIN leaves the gate armed…
    expect((await attemptUnlock('0000')).ok).toBe(false)
    expect(await stillPending(pending)).toBe(true)

    // …the right one resolves the queued read with the right answer.
    expect((await attemptUnlock('1234')).ok).toBe(true)
    expect(await pending).toBe('s3cret-value')
    expect(await vaultLocked()).toBe(false)
  })

  it('verifying the PIN while UNLOCKED still requires the right PIN', async () => {
    // The settings dialogs verify the current PIN with the vault open — a cached
    // key must never make a wrong PIN pass (change/disable would be a bypass).
    await createWrappedActiveKey('4321')
    expect(await vaultLocked()).toBe(false)
    expect((await attemptUnlock('1111')).ok).toBe(false)
    expect((await attemptUnlock('4321')).ok).toBe(true)
  })

  it('at rest the keyring holds only a wrapped key — no plaintext, no CryptoKey', async () => {
    await createWrappedActiveKey('2468')
    const { meta, rows } = await rawKeyring()
    expect(meta?.activeKeyId).toMatch(/^dk-/)
    expect(meta?.lock).toEqual({ failCount: 0, lockedUntil: 0 })
    const record = rows.get(meta!.activeKeyId) as { kind: string; ct: string; iters: number }
    expect(record.kind).toBe('wrapped')
    expect(record.iters).toBe(TEST_ITERS)
    expect(typeof record.ct).toBe('string')
  })

  it('throttles: free attempts, then a persisted doubling cooldown', async () => {
    await createWrappedActiveKey('9999')
    await lockVault()

    for (let i = 1; i <= 4; i++) {
      const r = await attemptUnlock('0000')
      expect(r.ok).toBe(false)
      expect(r.failCount).toBe(i)
      expect(r.retryAt).toBe(0)
    }
    const fifth = await attemptUnlock('0000')
    expect(fifth.failCount).toBe(5)
    expect(fifth.retryAt).toBeGreaterThan(Date.now())

    // Cooldown refuses even the RIGHT pin, and survives in the keyring (reload-proof).
    const blocked = await attemptUnlock('9999')
    expect(blocked.ok).toBe(false)
    expect(blocked.throttled).toBe(true)
    expect((await rawKeyring()).meta?.lock?.failCount).toBe(5)
  })

  it('cooldown schedule doubles from 15s and caps at 10 minutes', () => {
    expect(cooldownFor(0)).toBe(0)
    expect(cooldownFor(4)).toBe(0)
    expect(cooldownFor(5)).toBe(15_000)
    expect(cooldownFor(6)).toBe(30_000)
    expect(cooldownFor(8)).toBe(120_000)
    expect(cooldownFor(50)).toBe(600_000)
  })

  it('a skip duration parks a session key so the next boot stays unlocked', async () => {
    await createWrappedActiveKey('1234')
    const sealed = await sealSecret('keep-open')
    await applyUnlockSkip(60 * 60_000)

    const st = await appLockState()
    expect(st.skipMs).toBe(60 * 60_000)
    expect(st.skipUntil).toBeGreaterThan(Date.now())
    expect(st.locked).toBe(false)

    // Simulate a reload: drop in-memory keys, keep the keyring.
    __resetDeviceVaultForTests(TEST_ITERS)
    expect(await armVaultGateIfLocked()).toBe(false)
    expect(await vaultLocked()).toBe(false)
    expect(await openSecret(sealed)).toBe('keep-open')
  })

  it('empty skip clears the next lock date and does not survive a reload', async () => {
    await createWrappedActiveKey('1234')
    await persistSessionUnlock()
    await applyUnlockSkip(15 * 60_000)
    expect((await appLockState()).skipUntil).toBeGreaterThan(Date.now())

    await applyUnlockSkip(null)
    expect(await appLockState()).toMatchObject({ skipMs: null, skipUntil: null })

    __resetDeviceVaultForTests(TEST_ITERS)
    expect(await armVaultGateIfLocked()).toBe(true)
    expect(await vaultLocked()).toBe(true)
  })

  it('the radio preference persists without starting a skip window', async () => {
    await createWrappedActiveKey('1234')
    await lockVault()
    await setSkipLockMs(24 * 60 * 60_000)
    expect(await appLockState()).toMatchObject({ skipMs: 24 * 60 * 60_000, skipUntil: null, locked: true })
  })

  it('clearing the skip window drops the session key so Lock now stays locked', async () => {
    await createWrappedActiveKey('1234')
    await applyUnlockSkip(60 * 60_000)
    await clearUnlockSkip()
    await lockVault()
    __resetDeviceVaultForTests(TEST_ITERS)
    expect(await armVaultGateIfLocked()).toBe(true)
    expect(await vaultLocked()).toBe(true)
  })

  it('an envelope under a destroyed key rejects instead of hanging', async () => {
    const orphan: SealedValue = { _nxsealed: 1, ct: 'AAAA', iv: 'AAAA', k: 'dk-gone' }
    await expect(openSecret(orphan)).rejects.toThrow('unknown vault key')
  })
})

describe('app lock end-to-end across the secret stores', () => {
  it('enable re-keys every store; unlock/change/disable/wipe hold their invariants', async () => {
    __resetDeviceVaultForTests(TEST_ITERS)

    // ---- seed all four stores under the legacy plain key --------------------
    await setSecret('anthropic', 'sk-ant-e2e')
    const conn: Connection = {
      id: 'c-lock',
      venueId: 'binance',
      label: 'Binance',
      environment: null,
      scope: 'both',
      credentials: { apiKey: 'AK-lock', secret: 'S-lock' },
      accounts: [],
      status: 'active',
      connectedAt: 0
    }
    await saveConnection(conn)
    await setSealedSession('user-1', await sealSecret(JSON.stringify({ access_token: 'at', refresh_token: 'rt' })))
    await saveRecoverySnapshot(
      {
        format: 'nexow-backup',
        bundleVersion: 1,
        exportedAt: 0,
        includesSecrets: true,
        local: {},
        widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
        connections: [{ id: 'c-snap' }],
        secrets: [{ name: 'anthropic', value: 'sk-ant-e2e' }]
      } as unknown as BackupBundle,
      'import'
    )

    // ---- enable: everything rotates onto ONE wrapped key --------------------
    await enableAppLock('1234')
    expect(await appLockState()).toMatchObject({ enabled: true, locked: false })

    const { meta, rows } = await rawKeyring()
    const activeId = meta!.activeKeyId
    expect(activeId).toMatch(/^dk-/)
    // The retired plain keys are GONE — the wrapped record is the only key left.
    expect([...rows.keys()]).toEqual([activeId])
    expect((rows.get(activeId) as { kind: string }).kind).toBe('wrapped')

    // Every store's envelope now names the wrapped key and still round-trips.
    const settingsRaw = await openDB('nexow-settings', 1)
    const secretRow = (await settingsRaw.get('secrets', 'anthropic')) as SealedValue
    settingsRaw.close()
    expect(secretRow.k).toBe(activeId)
    expect(JSON.stringify(secretRow)).not.toContain('sk-ant-e2e')
    expect(await getSecret('anthropic')).toBe('sk-ant-e2e')

    const connsRaw = await openDB('nexow-connectors', 2)
    const connRow = (await connsRaw.get('connections', 'c-lock')) as { credentials: SealedValue }
    connsRaw.close()
    expect(connRow.credentials.k).toBe(activeId)
    expect((await listConnections())[0]!.credentials).toEqual({ apiKey: 'AK-lock', secret: 'S-lock' })

    expect(((await getSealedSession('user-1')) as SealedValue).k).toBe(activeId)
    const [snap] = await listRecoverySnapshots()
    expect(snap!.credentialsSealed!.k).toBe(activeId)
    expect((await openRecoveryBundle(snap!)).secrets).toEqual([{ name: 'anthropic', value: 'sk-ant-e2e' }])

    // ---- locked: reads queue, writes refuse ---------------------------------
    await lockVault()
    expect(await appLockState()).toMatchObject({ enabled: true, locked: true })
    await expect(setSecret('other', 'sk-x')).rejects.toBeTruthy()
    const pendingRead = getSecret('anthropic')
    expect(await stillPending(pendingRead)).toBe(true)
    expect((await attemptUnlock('1234')).ok).toBe(true)
    expect(await pendingRead).toBe('sk-ant-e2e')

    // ---- change PIN: old stops working, data survives -----------------------
    await changeAppLockPin('5678')
    await lockVault()
    expect((await attemptUnlock('1234')).ok).toBe(false)
    expect((await attemptUnlock('5678')).ok).toBe(true)
    expect(await getSecret('anthropic')).toBe('sk-ant-e2e')

    // ---- disable: back to a plain key, no unlock needed ---------------------
    await disableAppLock()
    expect(await appLockState()).toMatchObject({ enabled: false, locked: false })
    const after = await rawKeyring()
    expect((after.rows.get(after.meta!.activeKeyId) as { kind?: string }).kind).toBe('plain')
    expect(await getSecret('anthropic')).toBe('sk-ant-e2e')

    // ---- forgotten PIN wipe: never a bypass — the secrets die with the key --
    await enableAppLock('0007')
    await lockVault()
    await wipeAppLock()
    expect(await appLockState()).toMatchObject({ enabled: false, locked: false })
    expect(await getSecret('anthropic')).toBeUndefined()
    expect((await listConnections())[0]!.credentialsUnavailable).toBe(true)
    // …but the app itself keeps working on a fresh key.
    await setSecret('fresh', 'sk-new')
    expect(await getSecret('fresh')).toBe('sk-new')
  })
})
