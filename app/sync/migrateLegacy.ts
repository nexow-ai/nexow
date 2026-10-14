// One-time migration of a pre-rewrite account into per-entity cloud rows.
//
// Runs on every cloud-mode boot BEFORE hydration, and no-ops instantly for anyone
// who already has user_docs rows. For a first cloud boot it rescues BOTH legacy
// copies of the user's work:
//
//   * the legacy snapshot-sync bundle (user_sync row + `sync` Storage bucket blob,
//     with credentials spliced back from the old vault via credentialRef), and
//   * whatever the DEVICE still holds in the local-first IndexedDB/localStorage
//     stores (signed-out-era work, or edits a broken snapshot sync never captured —
//     the exact data-loss class this rewrite exists to end).
//
// Both are exploded into docs and UNIONED by id — the same only-adds model the old
// merge used. Where the same doc exists on both sides, the LOCAL copy wins (the
// device the user is looking at — the old per-item tiebreak). Credentials go to the
// encrypted vault, never into user_docs.
//
// The migration only ADDS cloud rows; it deletes nothing locally and nothing legacy
// (the old snapshot stays as rollback insurance until a later retirement sweep).

import type { DocWrite } from '~/sync/docTypes'
import { META_MIGRATED_DOC_ID } from '~/sync/docTypes'
import { bundleToDocs } from '~/sync/shred'
import { enqueueDocs, flushOutbox } from '~/sync/outbox'
import { syncClient, liveUid } from '~/sync/session'
import { withDeadline } from '~/sync/bootProgress'
import { pullMeta, fetchCloudBundle } from '~/sync/index'
import { openFromCloud } from '~/sync/credentials'
import { setVaultSecrets } from '~/sync/vault'
import { announceVaultChange } from '~/sync/vaultCache'
import type { BackupBundle } from '~/backup'
import { exportBundle } from '~/backup'
import { listAccounts } from '~/accounts/db'

/**
 * The device-side union exists for the legacy cutover: a local-first device
 * adopting its FIRST cloud account. On a device that already hosts OTHER
 * accounts, the leftover local stores belong to them — unioning would upload
 * another account's work (or a privacy-mode workspace) into this one. An
 * unreadable registry falls back to exporting (the pre-registry behaviour).
 */
async function deviceBundleIfOwn(uid: string): Promise<BackupBundle | null> {
  try {
    const others = (await listAccounts()).some((a) => a.userId && a.userId !== uid)
    if (others) return null
  } catch {
    /* no registry (first ever boot) — the device data can only be legacy */
  }
  return exportBundle({ includeSecrets: true }).catch(() => null)
}

function hasAnyContent(bundle: BackupBundle): boolean {
  const w = bundle.widgets
  return !!(
    w?.widgets?.length ||
    w?.library?.length ||
    w?.groups?.length ||
    w?.links?.length ||
    bundle.connections?.length ||
    bundle.secrets?.length ||
    Object.keys(bundle.local ?? {}).length
  )
}

async function legacySnapshotBundle(client: NonNullable<ReturnType<typeof syncClient>>, uid: string): Promise<BackupBundle | null> {
  try {
    const meta = await pullMeta(client, uid)
    if (!meta?.storage_path) return null
    const bundle = await fetchCloudBundle(client, meta)
    if (!bundle) return null
    // Splice the old vault's credentials back in (non-fatal on failure — the
    // bundle then simply migrates without secrets, same as the old pull).
    try { return await openFromCloud(bundle) } catch { return bundle }
  } catch {
    return null
  }
}

function mergeDocs(base: DocWrite[], winner: DocWrite[]): DocWrite[] {
  const merged = new Map<string, DocWrite>()
  for (const w of base) merged.set(`${w.collection} ${w.docId}`, w)
  for (const w of winner) merged.set(`${w.collection} ${w.docId}`, w)
  return [...merged.values()]
}

/** The completion marker row: written as the FINAL row of a fully-delivered
 *  migration (and re-written by privacy-mode deactivation, whose wipe deletes it). */
function migratedMarker(): DocWrite {
  return { collection: 'meta', docId: META_MIGRATED_DOC_ID, data: { at: Date.now() } }
}

/** Per-account "the cloud already carries the completion marker" hint. The probe below is
 *  a network round trip that sits under the splash on EVERY boot, and for a migrated
 *  account it always answers "skip". Only a POSITIVE answer (or a flush that delivered
 *  the marker) is remembered, so a cleared profile or a new device simply probes once. */
const migratedHintKey = (uid: string): string => `nexow-migrated:${uid}`

function migratedHint(uid: string): boolean {
  try {
    return localStorage.getItem(migratedHintKey(uid)) === '1'
  } catch {
    return false
  }
}

function rememberMigrated(uid: string): void {
  try {
    localStorage.setItem(migratedHintKey(uid), '1')
  } catch {
    /* blocked storage — the next boot just probes again */
  }
}

/**
 * Seed user_docs from the legacy copies if the account was never migrated.
 * Call while the storage mode is still 'local' (so exportBundle reads IndexedDB)
 * and BEFORE hydrateFromCloud. Returns true when a migration ran.
 *
 * The skip is keyed on an explicit COMPLETION MARKER doc, not on row count: a
 * partially-flushed migration leaves rows behind, and a count>0 skip would strand
 * the un-flushed remainder in a tab-lifetime outbox forever (half the account
 * invisible, nothing ever retrying). The marker rides the final batch, so until a
 * flush fully succeeds every boot re-runs the union — which is idempotent
 * (upserts, device-wins per doc by construction).
 */
export async function migrateLegacyIfNeeded(): Promise<boolean> {
  const client = syncClient()
  if (!client) return false
  const uid = await liveUid()
  if (!uid) return false
  if (migratedHint(uid)) return false

  // A hung probe (mobile radio still waking) must not sit under the splash, and
  // must not migrate either — seeding on top of unknown state is how data gets
  // duplicated. The next boot probes again; this one goes on to hydration.
  let count: number | null
  let error: { message: string } | null
  try {
    const probed = await withDeadline(
      Promise.resolve(
        client
          .from('user_docs')
          .select('doc_id', { count: 'exact', head: true })
          .eq('user_id', uid)
          .eq('collection', 'meta')
          .eq('doc_id', META_MIGRATED_DOC_ID)
      ),
      20_000,
      'migration probe timed out'
    )
    count = probed.count
    error = probed.error
  } catch {
    return false
  }
  if (error) return false
  if ((count ?? 0) > 0) {
    rememberMigrated(uid)
    return false
  }

  const [snapshot, local] = await Promise.all([
    legacySnapshotBundle(client, uid),
    deviceBundleIfOwn(uid)
  ])

  const sides: { writes: DocWrite[]; creds: { connectionId: string; credentials: Record<string, string> }[]; byok: { name: string; value: string }[] }[] = []
  for (const bundle of [snapshot, local]) {
    if (!bundle || !hasAnyContent(bundle)) continue
    const { writes, connectionCredentials, byokSecrets } = bundleToDocs(bundle)
    sides.push({ writes, creds: connectionCredentials, byok: byokSecrets })
  }
  if (!sides.length) {
    // Nothing legacy anywhere — mark completion so later boots skip the probe work
    // (and a device that acquires stale IDB later can never re-union it over the
    // account). Best-effort: a failed flush just re-probes next boot.
    enqueueDocs([migratedMarker()])
    if (await flushOutbox()) rememberMigrated(uid)
    return false
  }

  // Union both sides; the device's copy (second) wins per doc.
  const writes = sides.length === 2 ? mergeDocs(sides[0]!.writes, sides[1]!.writes) : sides[0]!.writes

  // Secrets: same union, device wins per name.
  const secrets = new Map<string, string>()
  for (const side of sides) {
    for (const c of side.creds) secrets.set(`connection:${c.connectionId}`, JSON.stringify(c.credentials))
    for (const s of side.byok) if (s.name === 'anthropic') secrets.set('anthropic', s.value)
  }

  // Secrets BEFORE the docs they belong to. The connection docs go live the moment
  // they flush, and a peer applying them refreshes its vault immediately — against a
  // vault that would not hold these rows yet, leaving every migrated connection
  // flagged `credentialsUnavailable` on that device with nothing to clear it.
  await setVaultSecrets([...secrets.entries()].map(([name, value]) => ({ name, value })))
  // setVaultSecrets writes rows directly (not via vaultCacheSet), so nothing has bumped
  // the marker other devices listen on. Announce it here so it rides the SAME batch as
  // the docs below — one flush, and a peer never sees the connections without also
  // being told the vault moved.
  announceVaultChange()

  // Marker LAST: batches flush in order, so it only reaches the cloud when every
  // data row before it did.
  enqueueDocs([...writes, migratedMarker()])
  const flushed = await flushOutbox()
  if (!flushed) throw new Error('legacy migration could not reach the cloud')
  rememberMigrated(uid)
  return true
}
