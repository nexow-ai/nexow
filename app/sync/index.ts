// LEGACY snapshot-sync transport — read-only remnants.
//
// The snapshot-sync machinery (whole-bundle push/pull with CAS revisions, domain
// checksums, merge/reconcile) is retired; per-entity replication (outbox.ts /
// replicator.ts) is the live path. What survives here is the minimal READ surface
// the one-time legacy migration (app/sync/migrateLegacy.ts) needs to rescue a
// pre-rewrite account's cloud snapshot:
//
//   - the `user_sync` metadata row (pullMeta), and
//   - the snapshot blob in the private `sync` Storage bucket (fetchCloudBundle).
//
// Nothing writes to either surface anymore; they get dropped by a later retirement
// migration once users have migrated.

import type { SupabaseClient } from '@supabase/supabase-js'
import { parseBundle, type BackupBundle } from '~/backup'

const BUCKET = 'sync'

export interface SyncMeta {
  revision: number
  updated_at: string | null
  device_id: string | null
  includes_secrets: boolean
  storage_path: string | null
  checksum: string | null
  bundle_version: number | null
}

/** Does this snapshot hold anything worth protecting from an overwrite? Real user
 *  data only — deliberately ignores the `local` record (settings/layout). Used by
 *  the recovery-restore stash gate; the legacy servers' `p_has_content` check drew
 *  the same line. */
export function bundleHasContent(bundle: BackupBundle): boolean {
  const w = bundle.widgets
  return (
    (w?.widgets?.length ?? 0) > 0 ||
    (w?.library?.length ?? 0) > 0 ||
    (w?.groups?.length ?? 0) > 0 ||
    (bundle.connections?.length ?? 0) > 0 ||
    // A SEALED cloud snapshot has its connections moved into the old vault,
    // represented by the ref — count it as content so a connections-only snapshot
    // isn't mistaken for empty.
    !!bundle.credentialRef
  )
}

/** Read the legacy sync metadata row, or null if this user never snapshot-synced. */
export async function pullMeta(client: SupabaseClient, userId: string): Promise<SyncMeta | null> {
  const { data, error } = await client
    .from('user_sync')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) {
    console.warn('[nexow] could not read sync metadata', error)
    return null
  }
  return (data as SyncMeta | null) ?? null
}

/** Storage RLS and a genuine 404 both surface as "Object not found" / "not found". */
export function isMissingStorageObject(error: unknown): boolean {
  const msg = (
    error instanceof Error
      ? error.message
      : String((error as { message?: string } | null)?.message ?? error ?? '')
  ).toLowerCase()
  return msg.includes('object not found') || msg.includes('not found')
}

/**
 * Download + parse the legacy cloud snapshot referenced by `meta` WITHOUT importing
 * it. `unseal` (openFromCloud) swaps a `credentialRef` back for the decrypted
 * {connections, secrets} so the returned bundle is plaintext. Throws on a missing
 * object / download / parse error; the caller decides how to surface it.
 */
export async function fetchCloudBundle(
  client: SupabaseClient,
  meta: SyncMeta,
  opts?: { unseal?: (bundle: BackupBundle) => Promise<BackupBundle> }
): Promise<BackupBundle> {
  if (!meta.storage_path) throw new Error('No snapshot to fetch')
  const { data, error } = await client.storage.from(BUCKET).download(meta.storage_path)
  if (error || !data) throw new Error(error?.message ?? 'Could not download snapshot')
  const bundle = parseBundle(await data.text())
  return opts?.unseal ? await opts.unseal(bundle) : bundle
}
