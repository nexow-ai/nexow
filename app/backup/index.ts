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
import { clearRecoverySnapshot } from '~/backup/recovery'
import { storageMode, setStorageMode } from '~/sync/mode'
import { withMirrorSuppressedAsync } from '~/sync/localMirror'
import { DEVICE_KEY_STORAGE } from '~/devices/deviceIdentity'
import { CAMERA_ROLL_DB_NAME } from '~/capture/cameraRoll'
import { WIDGET_FILES_DB_NAME } from '~/widgets/assets'
import { VERSION_PICTURES_DB_NAME } from '~/widgets/versionPictures'
import { isActiveWidgetDataMoveStorageKey } from '~/widgets/dataCollab/persistence'
import { hasRejectedOutboxRecovery } from '~/sync/outbox'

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

/** The id-keyed collections inside a widget dump. All must be arrays if present. */
const WIDGET_DUMP_ARRAYS = ['widgets', 'logs', 'library', 'links', 'attachments', 'state', 'groups', 'usage', 'notices', 'thumbnails'] as const

/**
 * Structurally validate a bundle's DESTRUCTIVE payload. Throws a user-facing error.
 *
 * importBundle is a clean-replace across three IndexedDB databases and localStorage, and it
 * is NOT atomic — there is no transaction spanning them. So a bundle that turns out to be
 * malformed halfway through (say `widgets.library` is a string, not an array) leaves the
 * device torn: widgets replaced, layout still pointing at the old ones. The only real
 * defence is to reject the whole bundle BEFORE the first write, which is what this does.
 *
 * `parseBundle` casts the widget dump rather than checking it, so an untrusted file could
 * previously reach importWidgetDb with any shape at all.
 */
export function assertImportable(bundle: BackupBundle): void {
  // A passphrase-sealed bundle must be opened (openBundleWithPassphrase) first — otherwise
  // its secrets are still ciphertext and importing would clear the device's existing
  // credentials against empty arrays. Fail loudly instead.
  if (bundle.secretsEnc) {
    throw new Error('This backup is passphrase-protected — unlock it before restoring.')
  }
  const w = bundle.widgets as unknown
  if (w == null || typeof w !== 'object' || Array.isArray(w)) {
    throw new Error('This backup’s widget data is malformed — nothing was changed.')
  }
  for (const key of WIDGET_DUMP_ARRAYS) {
    const v = (w as Record<string, unknown>)[key]
    if (v !== undefined && !Array.isArray(v)) {
      throw new Error(`This backup’s “${key}” data is malformed — nothing was changed.`)
    }
  }
  const local = bundle.local as unknown
  if (local != null && (typeof local !== 'object' || Array.isArray(local))) {
    throw new Error('This backup’s settings data is malformed — nothing was changed.')
  }
  if (bundle.connections !== undefined && !Array.isArray(bundle.connections)) {
    throw new Error('This backup’s connections data is malformed — nothing was changed.')
  }
  if (bundle.secrets !== undefined && !Array.isArray(bundle.secrets)) {
    throw new Error('This backup’s credentials data is malformed — nothing was changed.')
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
  const bundle: BackupBundle = {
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
  // Reject a structurally broken file at the door rather than partway through a restore.
  // (A passphrase-sealed bundle legitimately reaches here unopened, so skip that one check.)
  if (!bundle.secretsEnc) assertImportable(bundle)
  return bundle
}

// A restore is in flight. importBundle is a clean-replace across three IndexedDB databases
// and localStorage with no transaction spanning them, so a crash / tab-close / quota error
// mid-way leaves the device torn. We stamp this before the first write and clear it after
// the last, which makes a torn restore DETECTABLE on the next boot — the app can then point
// the user at their recovery snapshot instead of silently serving half-replaced state.
//
// Under the `nexow-sync-` prefix so it never travels inside a bundle (see isOwnedKey).
const IMPORT_INFLIGHT_KEY = 'nexow-sync-import-inflight'

/** Did a previous restore start and never finish? (Checked once on boot.) */
export function wasImportTorn(): boolean {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(IMPORT_INFLIGHT_KEY) != null
}

/** Acknowledge a torn restore (the user restored, or dismissed the warning). */
export function clearImportTornMarker(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem(IMPORT_INFLIGHT_KEY)
}

/**
 * Restore a bundle, replacing local state. IndexedDB stores are rewritten first, then
 * localStorage. The caller should reload the page afterwards so the in-memory useState
 * singletons re-read the restored storage.
 *
 * Validates the WHOLE bundle before the first write (see assertImportable), so a malformed
 * bundle can no longer destroy half the device on its way to failing.
 */
export async function importBundle(bundle: BackupBundle): Promise<void> {
  assertImportable(bundle) // throws BEFORE anything is touched

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(IMPORT_INFLIGHT_KEY, String(Date.now()))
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

  clearImportTornMarker() // the restore completed — the device is coherent again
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
  // Wiping the DEVICE is mode-independent. In cloud mode the store seams dispatch to
  // the cloud driver, which (a) would no-op against the already-cleared cache and
  // leave the device's IndexedDB — legacy widgets, sealed connector credentials —
  // fully intact after logout, and (b) would tombstone CLOUD docs for every removed
  // settings key via the localStorage mirror patch, deleting the account's prefs and
  // themes on every other device. Force the LOCAL driver and suppress mirror
  // replication for the duration: clearing this device must never touch the cloud.
  const prevMode = storageMode()
  setStorageMode('local')
  try {
    // An empty, secrets-inclusive bundle drives importBundle's clean-replace: it clears
    // every widget store, connections, secrets, and all owned localStorage keys.
    await withMirrorSuppressedAsync(() =>
      importBundle({
        format: BUNDLE_FORMAT,
        bundleVersion: BUNDLE_VERSION,
        exportedAt: 0,
        includesSecrets: true,
        local: {},
        widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [], notices: [] },
        connections: [],
        secrets: []
      })
    )
  } finally {
    setStorageMode(prevMode)
  }
  // The recovery DB is deliberately OUTSIDE importBundle's reach — that is what makes it a
  // safety net. But this is "remove my data from this device" on a shared/public computer, so
  // leaving full pre-import bundles (widgets, layout, sealed credentials) sitting in
  // `nexow-recovery` would defeat the entire point of the action. Wipe it too.
  await clearRecoverySnapshot()
  // importBundle deliberately leaves `nexow-sync-*` bookkeeping alone (it's device
  // state, not synced content). A full device wipe must clear it too, so the next
  // sign-in on this browser starts as a pristine, unlinked device.
  //
  // EXCEPT the device key. It rides the same prefix (one browser is one device
  // across sync and the device ledger) but it is not account state: it's this
  // browser saying "still me". Dropping it on sign-out mints a fresh one on the
  // next sign-in, which lands in the ledger as a device the account has never seen
  // — and every OTHER device of the account toasts "New sign-in on a device you
  // have not used before" about a laptop its owner just logged back into. A
  // security alert that fires on the routine case is one nobody reads. The key is
  // a random uuid scoped to the browser profile, never to the account (see
  // deviceIdentity's header), so keeping it discloses nothing about who was here.
  if (typeof localStorage !== 'undefined') {
    const toRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(SYNC_STATE_PREFIX) && k !== DEVICE_KEY_STORAGE && !isActiveWidgetDataMoveStorageKey(k)
        && !(k === 'nexow-sync-outbox' && hasRejectedOutboxRecovery())) toRemove.push(k)
    }
    for (const k of toRemove) localStorage.removeItem(k)
  }
  // Databases OUTSIDE the bundle's reach: agents, copilot history and panel themes
  // never rode the bundle, so the empty-bundle import above doesn't touch them —
  // historically they leaked across accounts on shared devices. A device wipe must
  // take them too. (nexow-accounts and nexow-keyring are deliberately spared: they
  // hold OTHER stored accounts' sealed sessions, and the device key that seals them —
  // per-account teardown is the caller's decision, not this wipe's.)
  if (typeof indexedDB !== 'undefined') {
    // 'nexow-posters' is the boot-poster cache — rendered stills of the account's
    // widgets. It lives outside the bundle by design (a cache, not content), so the
    // empty-bundle import above leaves it; on a shared computer that would be
    // pictures of the dashboards the user just asked to remove.
    // The camera roll is the same kind of leftover: photos and videos of whoever
    // used the camera widget, which the widget promised would stay on this device.
    // 'nexow-build-resume' holds a failed BYOK build's saved work (its request, files and
    // timeline) so Retry can continue it — the account's content, so it goes too.
    // 'nexow-widget-files' is privacy mode's copy of the images, videos and documents the
    // user put in widgets. Backups carry only the pointers to them, never the bytes.
    // 'nexow-version-pictures' is the per-version picture cache — like the posters, stills
    // of the account's widgets.
    for (const db of ['nexow-agents', 'nexow-copilot', 'nexow-themes', 'nexow-posters', 'nexow-docs-snapshot', 'nexow-build-resume', CAMERA_ROLL_DB_NAME, WIDGET_FILES_DB_NAME, VERSION_PICTURES_DB_NAME]) {
      try {
        indexedDB.deleteDatabase(db)
      } catch {
        /* best-effort — a blocked delete clears on the next boot's wipe */
      }
    }
  }
}
