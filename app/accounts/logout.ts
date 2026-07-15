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

import { wipeLocalData } from '~/backup'
import { flushOutbox, pendingWrites } from '~/sync/outbox'
import { teardownCloudReplication } from '~/sync/replicator'
import { isCloudMode } from '~/sync/mode'
import { syncClient, uid } from '~/sync/session'
import { deleteSealedSession, deleteSnapshot } from '~/accounts/db'

export async function signOutAndClean(opts?: {
  keepLocalData?: boolean
  /** Privacy-mode sign-out banks the workspace as the account's snapshot right
   *  before calling here — that snapshot is the ONLY surviving copy, so the
   *  caller passes keepSnapshot to spare it from the per-account teardown. */
  keepSnapshot?: boolean
}): Promise<void> {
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
      if (!opts?.keepSnapshot) await deleteSnapshot(userId)
    } catch {
      /* best-effort */
    }
  }

  if (!opts?.keepLocalData) {
    await wipeLocalData()
  }

  window.location.reload()
}
