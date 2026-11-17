// The cloud-default logout: sign out AND clean the device.
//
// Cloud mode: the cloud is the only durable home, so logout (1) flushes the last
// debounced edits up, (2) tears replication down, (3) signs out, (4) wipes every
// local trace — widget stores, mirrors, agents/copilot/themes DBs, recovery — and
// (5) drops the signing-out account's sealed session + banked snapshot. Other stored
// accounts' sealed sessions and the device keyring survive: they are what makes
// switching BACK to a still-authenticated account re-login-free. The signed-out
// account itself will need credentials again — that is what "log out" means.
//
// Privacy mode: the device is the ONLY copy, so logout must never destroy it.
// The workspace is banked under the account (sealed snapshot machinery) before the
// live working set is cleared; signing back in restores it.
//
// Both paths end in a reload: logout lands on the auth wall, and a fresh boot is
// the one rehydration path that can't leave a stale singleton behind. (The
// no-reload requirement covers ACCOUNT SWITCHING, which never passes through here.)

import { isWidgetAppRoute } from '~/widgets/pwa/boot'
import { wipeLocalData } from '~/backup'
import { flushOutbox, pendingWrites } from '~/sync/outbox'
import { teardownCloudReplication } from '~/sync/replicator'
import { isCloudMode } from '~/sync/mode'
import { syncClient, uid } from '~/sync/session'
import { deleteAccount, deleteSealedSession, deleteSnapshot, getActiveUserId, setActiveUserId } from '~/accounts/db'
import { clearPosterCacheFor } from '~/widgets/posterCache'
import { clearBootSnapshotFor } from '~/sync/bootSnapshot'
import { notify } from '~/utils/notify'
import { holdAccountTransition, privacyMoveInFlight } from '~/accounts/storageMoveGuard'

export async function signOutAndClean(opts?: {
  keepLocalData?: boolean
  /** Privacy-mode sign-out banks the workspace as the account's snapshot right
   *  before calling here — that snapshot is the ONLY surviving copy, so the
   *  caller passes keepSnapshot to spare it from the per-account teardown. */
  keepSnapshot?: boolean
}): Promise<void> {
  if (privacyMoveInFlight()) {
    notify({ level: 'info', title: 'Widget data is moving', description: 'Wait for the storage move to finish before signing out.' })
    return
  }
  const releaseTransition = holdAccountTransition()
  try {
    const client = syncClient()
    const userId = uid()

    if (isCloudMode()) {
      // The last few seconds of edits are still in the outbox — deliver them before
      // anything is torn down. flushOutbox reports failure by RESOLVING false (it
      // never throws), and teardown+wipe would silently discard those edits while the
      // sign-out copy promises they're safe in the cloud — so ask before proceeding.
      try {
        const flushed = await flushOutbox()
        if (!flushed && pendingWrites() > 0) {
          const proceed =
            typeof window === 'undefined'
            || window.confirm(
              'Some recent changes could not reach the cloud and will be lost if you sign out now. Sign out anyway?'
            )
          if (!proceed) return
        }
      } catch {
        /* best-effort */
      }
      teardownCloudReplication()
    }

    try {
      await client?.auth.signOut()
    } catch {
      /* the local wipe still proceeds — a dead token must not block leaving */
    }

    if (userId) {
      // Logging out revokes this DEVICE's standing access to the account: sealed
      // session and banked workspace snapshot both go. The switcher keeps the account
      // listed (identity metadata only) so re-entry prefills, but asks for credentials.
      try {
        await deleteSealedSession(userId)
        // The device's copy of the account's docs goes with its standing access.
        await clearBootSnapshotFor(userId)
        if (!opts?.keepSnapshot) await deleteSnapshot(userId)
      } catch {
        /* best-effort */
      }
    }

    if (!opts?.keepLocalData) {
      await wipeLocalData()
    }
    // An installed widget's on-device copy leaves with the session, whatever the mode.
    // Loaded only here: the cache module brings IndexedDB into the first-visit bundle otherwise.
    if (isWidgetAppRoute(window.location.pathname)) {
      await import('~/widgets/pwa/payloadCache').then((cache) => cache.clearWidgetAppCache())
    }

    window.location.reload()
  } finally { releaseTransition() }
}

/** Where the browser lands once an account has been deleted: the public page,
 *  which reads `?deleted=1` and says it is done. */
export const ACCOUNT_DELETED_LANDING = '/docs/delete-account?deleted=1'

/**
 * Leave the device after the account itself was deleted (/api/account/delete).
 *
 * Not signOutAndClean: there is no cloud left to flush the outbox to (and asking
 * "sign out anyway?" about edits to a deleted account would be absurd), and the
 * switcher must FORGET the account rather than keep it listed for re-entry —
 * db.ts deleteAccount drops its row, sealed session and snapshot together. The
 * poster cache goes too: it is the one durable picture of the account's
 * dashboards. Everything else on the device is wiped as on any logout, in both
 * sync modes — the person asked for their data to be gone.
 *
 * Other accounts stored on this device keep their sealed sessions. Ends on the
 * public deletion page, which confirms it; a full navigation, like the reload
 * every logout ends in, so no singleton outlives the account.
 */
export async function signOutAfterDeletion(userId: string | null): Promise<void> {
  if (isCloudMode()) teardownCloudReplication()

  try {
    // Local only: the server already revoked every session with the user.
    await syncClient()?.auth.signOut({ scope: 'local' })
  } catch {
    /* the local wipe still proceeds */
  }

  if (userId) {
    try {
      await deleteAccount(userId)
      await clearPosterCacheFor(userId)
      await clearBootSnapshotFor(userId)
      if ((await getActiveUserId()) === userId) await setActiveUserId(null)
    } catch {
      /* best-effort: the wipe below still clears the workspace */
    }
  }

  await wipeLocalData()
  window.location.assign(ACCOUNT_DELETED_LANDING)
}
