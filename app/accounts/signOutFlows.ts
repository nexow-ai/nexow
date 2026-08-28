// The sign-out flows behind SignOutModal, shared by its two parents
// (AccountPanel, ProfileHeaderMenu) so they can't drift apart.
//
// Cloud mode needs no helper: the cloud is the durable home, so sign-out is a
// plain `signOutAndClean()` — flush, teardown, sign out, wipe, reload.
//
// Privacy mode is different: this device holds the ONLY copy of the workspace,
// so the default sign-out BANKS it under the account first — the same
// bundle+putSnapshot machinery the account switcher uses — and only then cleans
// the device. Signing back in on this device restores the banked snapshot. A
// failed bank ABORTS the sign-out (throws): refusing to sign out is a
// recoverable annoyance; destroying the only copy is not. The destructive
// "erase from this device" variant (shared/public computers) skips banking and
// is just `signOutAndClean()` too.

import { exportBundle } from '~/backup'
import { putSnapshot } from '~/accounts/db'
import { signOutAndClean } from '~/accounts/logout'
import { uid, liveUid } from '~/sync/session'
import { DEVICE_KEY_STORAGE } from '~/devices/deviceIdentity'

// Account-scoped sync bookkeeping travels WITH the snapshot (mirrors useAccounts'
// captureSyncKeys) so the returning account fast-forwards instead of re-syncing
// from scratch. The device id is per-DEVICE, not per-account — it stays put.
const SYNC_PREFIX = 'nexow-sync-'
const SYNC_DEVICE_KEY = DEVICE_KEY_STORAGE

function captureSyncKeys(): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof localStorage === 'undefined') return out
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (!k || !k.startsWith(SYNC_PREFIX) || k === SYNC_DEVICE_KEY) continue
    const v = localStorage.getItem(k)
    if (v != null) out[k] = v
  }
  return out
}

/**
 * Privacy-mode sign-out: bank the workspace under the account, THEN sign out and
 * clean the device. Throws (and signs out nothing) when the bank fails — the
 * caller surfaces the error and the workspace stays untouched.
 */
export async function bankWorkspaceThenSignOut(): Promise<void> {
  const userId = uid() ?? (await liveUid())
  if (!userId) {
    throw new Error('No signed-in account to save the workspace under.')
  }
  // Same banking code as useAccounts' snapshotCurrent: the full bundle including
  // secrets, plus the account-scoped sync keys. Any throw here propagates —
  // signOutAndClean below must not run without a successful bank.
  const bundle = await exportBundle({ includeSecrets: true })
  await putSnapshot(userId, { bundle, sync: captureSyncKeys() })
  // keepSnapshot: the default logout drops the account's banked snapshot along
  // with its sealed session — here the snapshot IS the surviving copy.
  await signOutAndClean({ keepLocalData: false, keepSnapshot: true })
}
