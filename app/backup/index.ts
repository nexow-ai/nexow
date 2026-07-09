// Export/import the user's entire local state as a single versioned JSON bundle
// (SCALABILITY_FINDINGS #27). For a local-first, no-server app this is the only
// recovery path off one browser profile: clearing site data, switching machines,
// or a quota eviction otherwise wipes every generated widget, dashboard, link and
// stored key with no way back.
//
// Import is REPLACE semantics — the whole record graph (widgets, links, runtime
// state, groups) is restored verbatim, so ids stay consistent and cascade/link
// integrity is preserved without id remapping. A merge/append import is a harder,
// separate feature and is intentionally out of scope here.
//
// Credentials (venue keys, the BYOK Anthropic key) live in IndexedDB and are only
// included when the user explicitly opts in; localStorage holds no secrets, so it
// always travels with the bundle.

import { exportWidgetDb, importWidgetDb, type WidgetDbDump } from '~/widgets/db'
import { exportConnections, importConnections } from '~/connections/connectionDb'
import { exportSecrets, importSecrets } from '~/utils/persistence/settingsDb'
import type { Connection } from '~/connections/connectionTypes'
import type { EncryptedSecrets } from '~/backup/passphrase'
import { isWindowScopedKey } from '~/utils/persistence/windowScope'

export const BUNDLE_FORMAT = 'nexow-backup'
export const BUNDLE_VERSION = 1

export interface BackupBundle {
  format: typeof BUNDLE_FORMAT
  bundleVersion: number
  exportedAt: number
  includesSecrets: boolean
  /** localStorage keys we own (workspace layout, appearance, prefs). No secrets. */
  local: Record<string, string>
  widgets: WidgetDbDump
  /** Venue connections (carry credentials) — empty unless secrets were included.
   *  For a CLOUD-SYNC snapshot these are sealed into the server vault instead and
   *  this stays empty; see `credentialRef`. Local backup files keep them inline. */
  connections: Connection[]
  /** Secrets store (BYOK Anthropic key) — empty unless secrets were included.
   *  Sealed into the vault for cloud sync (see `credentialRef`); inline for backups. */
  secrets: { name: string; value: string }[]
  /** CLOUD-SYNC ONLY: opaque reference to the encrypted-vault row holding this
   *  snapshot's {connections, secrets}. Present only on snapshots uploaded to the
   *  `sync` bucket by app/sync/credentials.ts; never written by a local backup export
   *  (which keeps credentials inline when the user opts in). The reference itself is
   *  not a secret — the ciphertext lives server-side, decryptable only via the
   *  vault's key. See supabase/migrations/0011_sync_credentials.sql. */
  credentialRef?: string
  /** LOCAL BACKUP FILE ONLY: the {connections, secrets} payload sealed under the
   *  user's passphrase (PBKDF2 -> AES-GCM). When present, `connections`/`secrets`
   *  are empty and must be restored via openBundleWithPassphrase before import. This
   *  is the file-portable analogue of `credentialRef`; see app/backup/passphrase.ts. */
  secretsEnc?: EncryptedSecrets
}

// Cloud-sync bookkeeping (revision, last-synced checksum, device id, per-device
// prefs) is written under this prefix. It is deliberately NOT part of a bundle:
// it's device-local, and round-tripping it through the synced snapshot would let
// one device's revision clobber another's and make the checksum self-referential.
// See app/sync/index.ts and app/composables/account/useSync.ts.
const SYNC_STATE_PREFIX = 'nexow-sync-'

function isOwnedKey(k: string): boolean {
  if (k.startsWith(SYNC_STATE_PREFIX)) return false
  return k.startsWith('nexow:') || k.startsWith('nexow-')
}

function dumpLocal(): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof localStorage === 'undefined') return out
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    // Skip per-window view state (open panels / panel widths). It lives in sessionStorage
    // now, but a stale localStorage copy from an older build must never enter the bundle —
    // otherwise one window's panels would sync to every device. See windowScope.ts.
    if (!k || !isOwnedKey(k) || isWindowScopedKey(k)) continue
    const v = localStorage.getItem(k)
    if (v != null) out[k] = v
  }
  return out
}

/**
 * A pristine, secrets-inclusive empty bundle. Importing it drives importBundle's
 * clean-replace to wipe every widget store, connections, secrets and owned
 * localStorage key — i.e. reset the device to a fresh-install workspace. Used when
 * adding a NEW account on this device so it starts clean (and then pulls its own
 * data from the cloud) instead of inheriting the previous account's workspace.
 */
export function emptyBundle(): BackupBundle {
  return {
    format: BUNDLE_FORMAT,
    bundleVersion: BUNDLE_VERSION,
    exportedAt: 0,
    includesSecrets: true,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  }
}

/** Snapshot all local state into a bundle. */
export async function exportBundle(opts: { includeSecrets: boolean }): Promise<BackupBundle> {
  const [widgets, connections, secrets] = await Promise.all([
    exportWidgetDb(),
    opts.includeSecrets ? exportConnections() : Promise.resolve<Connection[]>([]),
    opts.includeSecrets ? exportSecrets() : Promise.resolve<{ name: string; value: string }[]>([])
  ])
  return {
    format: BUNDLE_FORMAT,
    bundleVersion: BUNDLE_VERSION,
    exportedAt: Date.now(),
    includesSecrets: opts.includeSecrets,
    local: dumpLocal(),
    widgets,
    connections,
    secrets
  }
}

/** Parse + validate untrusted JSON text into a bundle, or throw a friendly error. */
export function parseBundle(text: string): BackupBundle {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('That file is not a Nexow backup.')
  const b = parsed as Partial<BackupBundle>
  if (b.format !== BUNDLE_FORMAT) throw new Error('That file is not a Nexow backup.')
  if (typeof b.bundleVersion !== 'number' || b.bundleVersion > BUNDLE_VERSION) {
    throw new Error('This backup was made by a newer version of Nexow and can’t be imported here.')
  }
  return {
    format: BUNDLE_FORMAT,
    bundleVersion: b.bundleVersion,
    exportedAt: typeof b.exportedAt === 'number' ? b.exportedAt : 0,
    includesSecrets: !!b.includesSecrets,
    local: b.local && typeof b.local === 'object' ? b.local : {},
    widgets: (b.widgets ?? {}) as WidgetDbDump,
    connections: Array.isArray(b.connections) ? b.connections : [],
    secrets: Array.isArray(b.secrets) ? b.secrets : [],
    // Carried through for cloud-sync snapshots; absent on local backup files.
    ...(typeof b.credentialRef === 'string' ? { credentialRef: b.credentialRef } : {}),
    // Carried through for passphrase-protected local backups; opened before import.
    ...(b.secretsEnc && typeof b.secretsEnc === 'object' ? { secretsEnc: b.secretsEnc } : {})
  }
}

/**
 * Restore a bundle, replacing local state. IndexedDB stores are rewritten first,
 * then localStorage. The caller should reload the page afterwards so the in-memory
 * useState singletons re-read the restored storage.
 */
export async function importBundle(bundle: BackupBundle): Promise<void> {
  // A passphrase-sealed bundle must be opened (openBundleWithPassphrase) first —
  // otherwise its secrets are still ciphertext and importing would clear the
  // device's existing credentials against empty arrays. Fail loudly instead.
  if (bundle.secretsEnc) {
    throw new Error('This backup is passphrase-protected — unlock it before restoring.')
  }
  await importWidgetDb(bundle.widgets ?? {})
  if (bundle.includesSecrets) {
    await importConnections(bundle.connections ?? [])
    await importSecrets(bundle.secrets ?? [])
  }
  if (typeof localStorage !== 'undefined') {
    // Clean-replace the keys we own so a restore doesn't leave stale state behind.
    const toRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && isOwnedKey(k)) toRemove.push(k)
    }
    for (const k of toRemove) localStorage.removeItem(k)
    for (const [k, v] of Object.entries(bundle.local ?? {})) {
      if (typeof v === 'string') localStorage.setItem(k, v)
    }
  }
}

/**
 * Erase ALL of this device's local Nexow state — every widget store, connections,
 * secrets, layout, appearance/settings, AND the sync bookkeeping. Used by "sign out &
 * remove from this device" on a shared/public computer. The caller should reload
 * afterwards so the in-memory useState singletons reset to a clean install.
 *
 * This does NOT touch the cloud: a user who synced keeps their data in the cloud and
 * can restore it by signing in on their own device. Removing only clears the browser.
 */
export async function wipeLocalData(): Promise<void> {
  // An empty, secrets-inclusive bundle drives importBundle's clean-replace: it clears
  // every widget store, connections, secrets, and all owned localStorage keys.
  await importBundle({
    format: BUNDLE_FORMAT,
    bundleVersion: BUNDLE_VERSION,
    exportedAt: 0,
    includesSecrets: true,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: []
  })
  // importBundle deliberately leaves `nexow-sync-*` bookkeeping alone (it's device
  // state, not synced content). A full device wipe must clear it too, so the next
  // sign-in on this browser starts as a pristine, unlinked device.
  if (typeof localStorage !== 'undefined') {
    const toRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(SYNC_STATE_PREFIX)) toRemove.push(k)
    }
    for (const k of toRemove) localStorage.removeItem(k)
  }
}
