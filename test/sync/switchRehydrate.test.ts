// @vitest-environment happy-dom
//
// An account switch replaces the `nexow-sync-*` keys in localStorage with the INCOMING
// account's baseline (useAccounts.restoreSyncKeys). But useSync's module-level mirrors —
// accountId / localRevision / lastChecksum — still hold the OUTGOING account's values
// until something re-reads them.
//
// Left stale, `baselineFor(incoming)` sees accountId !== incoming, discards the baseline as
// cross-account, and hands decideReconcile `{revision: 0, checksum: null}`. A perfectly
// in-sync account then classifies as an unlinked first link → 'prompt' → the merge sheet,
// on EVERY switch. rehydrateWorkspace() calls rehydrateBookkeeping() to close that gap.

import { describe, it, expect, beforeEach } from 'vitest'
import { baselineFor, rehydrateBookkeeping, resetRuntimeState, merge, establish, behind } from '~/sync/state'
import { decideReconcile } from '~/sync/reconcile'

const ALICE = 'alice-uid'
const BOB = 'bob-uid'

/** What restoreSyncKeys() writes when it hands an account back its own baseline. */
function installSyncKeys(account: string, revision: number, checksum: string) {
  localStorage.setItem('nexow-sync-account', account)
  localStorage.setItem('nexow-sync-revision', String(revision))
  localStorage.setItem('nexow-sync-checksum', checksum)
}

beforeEach(() => {
  localStorage.clear()
  resetRuntimeState()
})

describe('sync bookkeeping across an account switch', () => {
  it('adopts the incoming account\'s baseline from the restored keys', () => {
    // Alice was active and synced at rev 7.
    installSyncKeys(ALICE, 7, 'alice-checksum')
    rehydrateBookkeeping()
    expect(baselineFor(ALICE)).toEqual({ revision: 7, checksum: 'alice-checksum' })

    // Switch to Bob: useAccounts swaps the keys, rehydrateWorkspace re-reads them.
    installSyncKeys(BOB, 3, 'bob-checksum')
    rehydrateBookkeeping()

    expect(baselineFor(BOB)).toEqual({ revision: 3, checksum: 'bob-checksum' })
    // And Alice's baseline is no longer trusted while Bob is signed in.
    expect(baselineFor(ALICE)).toEqual({ revision: 0, checksum: null })
  })

  it('an in-sync account switched INTO stays idle — it must not prompt a merge', () => {
    installSyncKeys(BOB, 3, 'bob-checksum')
    rehydrateBookkeeping()

    const base = baselineFor(BOB)
    const action = decideReconcile({
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'bob-checksum', // Bob's restored workspace, unchanged
      baselineChecksum: base.checksum,
      localRevision: base.revision,
      meta: {
        revision: 3, // cloud agrees
        checksum: 'bob-checksum',
        updated_at: null,
        device_id: 'this-device',
        includes_secrets: false,
        storage_path: 'bob/3.json',
        bundle_version: 1
      } as never
    })
    expect(action).toBe('adopt') // silent — NOT 'prompt'
  })

  it('WITHOUT the rehydrate, the same switch prompts a merge (the bug)', () => {
    // Alice's mirrors are live...
    installSyncKeys(ALICE, 7, 'alice-checksum')
    rehydrateBookkeeping()

    // ...the keys are swapped to Bob's, but nothing re-reads them.
    installSyncKeys(BOB, 3, 'bob-checksum')

    const base = baselineFor(BOB) // accountId still says ALICE → baseline discarded
    expect(base).toEqual({ revision: 0, checksum: null })

    const action = decideReconcile({
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'bob-checksum',
      baselineChecksum: base.checksum,
      localRevision: base.revision,
      meta: {
        revision: 3,
        checksum: 'bob-checksum',
        updated_at: null,
        device_id: 'this-device',
        includes_secrets: false,
        storage_path: 'bob/3.json',
        bundle_version: 1
      } as never
    })
    // Identical content on both sides still adopts (the checksum fast-path saves us here),
    // but the moment Bob's cloud is even one revision ahead there is no ancestor to
    // fast-forward from, and it becomes a prompt:
    expect(action).toBe('adopt')

    const behindCloud = decideReconcile({
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum: 'bob-checksum',
      baselineChecksum: base.checksum,
      localRevision: base.revision,
      meta: {
        revision: 4, // a peer device pushed
        checksum: 'bob-newer',
        updated_at: null,
        device_id: 'peer',
        includes_secrets: false,
        storage_path: 'bob/4.json',
        bundle_version: 1
      } as never
    })
    expect(behindCloud).toBe('prompt') // ← the merge sheet on every switch
  })
})

describe('runtime state is dropped on switch', () => {
  it('clears a pending merge / establish so it cannot leak across accounts', () => {
    merge.value = { meta: {}, local: {}, cloud: {}, states: {}, choices: {} } as never
    establish.value = { bundle: {} as never, checksum: 'x' }
    behind.value = true

    resetRuntimeState()

    expect(merge.value).toBeNull()
    expect(establish.value).toBeNull()
    expect(behind.value).toBe(false)
  })
})
