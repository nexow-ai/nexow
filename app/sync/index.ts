// Cloud-sync transport: push/pull a whole-state snapshot to Supabase.
//
// This is the plumbing layer under useSync. It reuses the existing backup
// serialization (app/backup/index.ts) verbatim — a snapshot IS a BackupBundle —
// and moves it over two Supabase surfaces:
//   - the bundle blob lives in the private `sync` Storage bucket at
//     `<uid>/<revision>.json` (large, widget code included);
//   - a small `user_sync` metadata row holds the monotonic revision used as a
//     compare-and-swap token so two devices can't silently clobber each other.
//
// Convergence is last-write-wins at snapshot granularity: correct for
// non-simultaneous editing; a true conflict surfaces as a CAS failure that
// useSync resolves by pulling. Import is REPLACE semantics, so the caller reloads
// the page afterwards (same contract as the manual restore).

import type { SupabaseClient } from '@supabase/supabase-js'
import { exportBundle, importBundle, parseBundle, type BackupBundle } from '~/backup'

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

// ---- checksums -------------------------------------------------------------

/** Deterministic JSON (sorted object keys) so identical content hashes the same
 *  across reloads regardless of localStorage/IndexedDB enumeration order. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** Content fingerprint of a bundle. `exportedAt` is excluded so unchanged state
 *  doesn't look dirty just because time passed. */
export async function bundleChecksum(bundle: BackupBundle): Promise<string> {
  const { exportedAt: _ignore, ...rest } = bundle
  return await sha256Hex(stableStringify(rest))
}

/** Does this snapshot hold anything worth protecting from an overwrite? Used to
 *  decide whether a first sign-in on a device needs the reconcile prompt. This is the
 *  STRICT anti-wipe signal — real user data only — and stays the guard for refusing
 *  an empty remote and for the server's `p_has_content` check. Deliberately ignores
 *  the `local` record (settings/layout); see bundleHasSyncableState for why. */
export function bundleHasContent(bundle: BackupBundle): boolean {
  const w = bundle.widgets
  return (
    (w?.widgets?.length ?? 0) > 0 ||
    (w?.library?.length ?? 0) > 0 ||
    (w?.groups?.length ?? 0) > 0 ||
    (bundle.connections?.length ?? 0) > 0 ||
    // A SEALED cloud snapshot has its connections moved into the vault, represented
    // here by the ref — count it as content so a connections-only snapshot isn't
    // mistaken for empty (which would let the pull-refuse guard reject a valid remote).
    !!bundle.credentialRef
  )
}

/**
 * Does this snapshot hold anything worth SEEDING or PUSHING — INCLUDING settings-only
 * state (appearance, language, panel/layout prefs) that `bundleHasContent` ignores?
 *
 * The strict `bundleHasContent` treats a device that has only customized settings —
 * no widget yet — as empty, so those customizations would never seed the cloud and
 * never auto-push: the user's theme/language wouldn't reach a second device until they
 * happened to create a widget. This broader predicate also counts the `local` record,
 * so settings-only state syncs.
 *
 * Loosening the seed/push gates with this is SAFE because the anti-wipe guards stay
 * strict and layered on `bundleHasContent`: the server refuses any content-less push
 * (`p_has_content=false`) over a populated snapshot, and pull still refuses an empty
 * remote over populated local. Every owned settings key is written only on user change
 * (never eagerly with defaults) and dumpLocal() already strips `nexow-sync-*`
 * bookkeeping, so a non-empty `local` reliably means the user customized something.
 */
export function bundleHasSyncableState(bundle: BackupBundle): boolean {
  return bundleHasContent(bundle) || Object.keys(bundle.local ?? {}).length > 0
}

/** Build a snapshot + its checksum for the given secret policy. */
export async function buildSnapshot(includeSecrets: boolean): Promise<{ bundle: BackupBundle; checksum: string }> {
  const bundle = await exportBundle({ includeSecrets })
  const checksum = await bundleChecksum(bundle)
  return { bundle, checksum }
}

// ---- metadata --------------------------------------------------------------

/** Read the server's sync metadata row, or null if this user has never synced. */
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

// ---- push / pull -----------------------------------------------------------

export type PushResult =
  | { ok: true; revision: number; checksum: string; path: string }
  | { ok: false; conflict: boolean; error?: string }

/**
 * Upload the bundle then compare-and-swap the metadata row. On a CAS conflict
 * (another device pushed since `expectedRevision`) the just-uploaded object is
 * cleaned up and `{ ok:false, conflict:true }` is returned so the caller pulls.
 */
export async function pushSnapshot(opts: {
  client: SupabaseClient
  userId: string
  expectedRevision: number
  includeSecrets: boolean
  deviceId: string
  bundle: BackupBundle
  checksum: string
}): Promise<PushResult> {
  const nextRevision = opts.expectedRevision + 1
  const path = `${opts.userId}/${nextRevision}.json`
  const blob = new Blob([JSON.stringify(opts.bundle)], { type: 'application/json' })

  const { error: upErr } = await opts.client.storage
    .from(BUCKET)
    .upload(path, blob, { upsert: true, contentType: 'application/json' })
  if (upErr) return { ok: false, conflict: false, error: upErr.message }

  const { data, error } = await opts.client.rpc('sync_push', {
    p_expected: opts.expectedRevision,
    p_path: path,
    p_checksum: opts.checksum,
    p_device: opts.deviceId,
    p_includes_secrets: opts.includeSecrets,
    p_bundle_version: opts.bundle.bundleVersion,
    // Report whether this snapshot holds real data so the server can refuse an empty
    // push over a non-empty snapshot — the server-side backstop for the useSync
    // guards (protects even a stale/buggy client from wiping the cloud).
    p_has_content: bundleHasContent(opts.bundle)
  })

  // sync_push returns the new revision, or NULL on a CAS miss (conflict).
  const revision = typeof data === 'number' ? data : Array.isArray(data) ? Number(data[0]) : null
  if (error || revision == null || Number.isNaN(revision)) {
    // Clean up the object we optimistically uploaded — but NEVER when a concurrent winner
    // committed this exact path. Two devices at the same `expectedRevision` compute the
    // SAME `<uid>/<rev>.json`, so a naive delete here removes the LIVE snapshot the winner
    // just committed, leaving `user_sync.storage_path` dangling — which surfaces as the
    // recurring "Object not found" on every subsequent pull/merge.
    await removeUploadIfOrphan(opts.client, opts.userId, path)
    return { ok: false, conflict: !error, error: error?.message }
  }

  // Best-effort: prune the previous revision's object.
  if (opts.expectedRevision > 0) {
    void opts.client.storage.from(BUCKET).remove([`${opts.userId}/${opts.expectedRevision}.json`])
  }
  return { ok: true, revision, checksum: opts.checksum, path }
}

/**
 * Delete an object we optimistically uploaded after a CAS miss — UNLESS the server's live
 * snapshot references it. On a same-revision race two devices upload the identical
 * `<uid>/<rev>.json`, so the winner's committed object lives at the very path the loser is
 * about to clean up; deleting it orphans the live snapshot and every later pull reports
 * "Object not found". We only remove the object when the current `user_sync` row points
 * elsewhere (a genuine orphan — the server jumped more than one revision past us). If the
 * check can't be made, we KEEP the object: a stray orphan is harmless, a deleted live one
 * is not.
 */
async function removeUploadIfOrphan(client: SupabaseClient, userId: string, path: string): Promise<void> {
  try {
    const { data } = await client
      .from('user_sync')
      .select('storage_path')
      .eq('user_id', userId)
      .maybeSingle()
    const live = (data as { storage_path?: string | null } | null)?.storage_path ?? null
    if (live === path) return // a peer committed this exact object — must not delete it
  } catch {
    return // can't confirm ownership → err on the safe side and keep it
  }
  void client.storage.from(BUCKET).remove([path])
}

export type PullResult =
  | { ok: true }
  | { ok: false; error: string; refusedEmpty?: boolean; missingObject?: boolean }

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
 * Download the snapshot referenced by `meta` and REPLACE local state with it.
 * The caller must reload the page afterwards so the in-memory useState singletons
 * re-read the restored storage.
 *
 * When `opts.refuseEmpty` is set (the caller passes this only when local has real
 * data), an EMPTY remote snapshot is refused instead of imported — that snapshot
 * only exists when the cloud was poisoned by an empty push, and importing it would
 * silently wipe a populated device. The caller surfaces a reconcile choice instead.
 */
export async function pullSnapshot(
  client: SupabaseClient,
  meta: SyncMeta,
  opts?: {
    refuseEmpty?: boolean
    /** Transform applied AFTER the empty-check and BEFORE import — the cloud path
     *  injects openFromCloud here to swap a `credentialRef` back for the decrypted
     *  {connections, secrets}. Defaults to identity so the pure transport (and its
     *  unit tests) work unchanged. */
    unseal?: (bundle: BackupBundle) => Promise<BackupBundle>
  }
): Promise<PullResult> {
  if (!meta.storage_path) return { ok: false, error: 'No snapshot to pull' }
  const { data, error } = await client.storage.from(BUCKET).download(meta.storage_path)
  if (error || !data) {
    const message = error?.message ?? 'Could not download snapshot'
    if (isMissingStorageObject(error ?? message)) {
      return { ok: false, error: message, missingObject: true }
    }
    return { ok: false, error: message }
  }
  let bundle: BackupBundle
  try {
    bundle = parseBundle(await data.text())
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Corrupt snapshot' }
  }
  if (opts?.refuseEmpty && !bundleHasContent(bundle)) {
    return { ok: false, error: 'Remote snapshot is empty', refusedEmpty: true }
  }
  const toImport = opts?.unseal ? await opts.unseal(bundle) : bundle
  await importBundle(toImport)
  return { ok: true }
}

/**
 * Download + parse the cloud snapshot referenced by `meta` WITHOUT importing it —
 * the read half of `pullSnapshot`, used by the merge flow which needs both sides in
 * memory to diff before deciding what to write. `unseal` (openFromCloud) swaps a
 * `credentialRef` back for the decrypted {connections, secrets} so the returned
 * bundle is plaintext and directly comparable to a local export. Throws on a missing
 * object / download / parse error; the caller surfaces it as a sync error.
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
