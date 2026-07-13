// The cloud-sync singleton state: every reactive ref the UI binds to, the device-local
// bookkeeping mirrors, and the small setters that keep the two in step.
//
// Module-level (not per-caller) because sync IS a singleton — one device, one baseline,
// one in-flight operation. useSync() is the composable face of this; the operations in
// useSync mutate it through the setters below rather than poking refs directly, so every
// point that records a fresh baseline also tags the account and clears the derived
// "changed / behind" signals.
//
// Device-local bookkeeping (revision / last-synced checksum / device id / prefs) is
// persisted under `nexow-sync-*`, which app/backup/index.ts deliberately keeps OUT of the
// synced bundle — round-tripping it would let one device's revision clobber another's and
// make the checksum self-referential.

import { ref, computed, type Ref } from 'vue'
import { notify } from '~/utils/notify'
import type { BackupBundle } from '~/backup'
import type { SyncMeta } from '~/sync'
import { fingerprint, saveBaseline, diffAgainstBaseline, type DomainDelta } from '~/sync/baseline'
import type { DomainState, DomainChoice, WidgetItemChoices, WidgetItemCollection } from '~/sync/merge'
import type { SyncDomain } from '~/sync/domains'
import type { RecoverySnapshot } from '~/backup/recovery'
import { snoozeReconcile } from '~/sync/guards'
import { realtimeSyncEnabled } from '~/sync/realtimePref'

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'reconcile'

/** Result of an explicit pushNow() — drives the header Save affordance feedback. */
export type PushOutcome = 'saved' | 'merge' | 'noop' | 'failed'

/** High-level state the header Save button renders (git-like). */
export type SyncState = 'signed-out' | 'clean' | 'unsaved' | 'updates' | 'diverged' | 'syncing' | 'error'

/** Everything the merge sheet needs to let the user resolve a divergence per domain.
 *  Built lazily by `openMerge` (downloads the cloud bundle + classifies the domains). */
export interface MergeContext {
  meta: SyncMeta
  /** This device's current snapshot (plaintext). */
  local: BackupBundle
  /** The cloud snapshot, unsealed (credentials restored). */
  cloud: BackupBundle
  /** Per-domain 3-way classification vs the last-synced baseline. */
  states: Record<SyncDomain, DomainState>
  /** The side chosen for each domain (auto for non-conflicts; user-flippable conflicts). */
  choices: Record<SyncDomain, DomainChoice>
  /** When the WIDGETS domain conflicts, its per-item classification (widgets / library /
   *  groups, keyed by id) so the sheet can resolve individual widgets instead of the whole
   *  bucket. Absent when widgets isn't a conflict. */
  itemStates?: Record<WidgetItemCollection, Record<string, DomainState>>
  /** The chosen side per item (auto for non-conflicts; user-flippable conflicts). Passed
   *  to buildMergedBundle so the widgets domain merges per-item. */
  itemChoices?: WidgetItemChoices
}

// ---- persisted keys --------------------------------------------------------

export const AUTO_KEY = 'nexow-sync-auto'
export const SECRETS_KEY = 'nexow-sync-secrets'
const REV_KEY = 'nexow-sync-revision'
const CHECKSUM_KEY = 'nexow-sync-checksum'
const LAST_KEY = 'nexow-sync-last'
const DEVICE_KEY = 'nexow-sync-device'
// The account (user id) the current baseline — revision + last-synced checksum — belongs
// to. Persisted so the baseline SURVIVES sign-out: re-signing into the SAME account
// fast-forwards instead of prompting, while a DIFFERENT account is treated as an unlinked
// first link (the baseline is ignored). This is what stops the reconcile modal from
// popping up on every returning sign-in.
const ACCOUNT_KEY = 'nexow-sync-account'

// ---- runtime state (not persisted) -----------------------------------------

export const status = ref<SyncStatus>('idle')
export const error = ref<string | null>(null)
/** A pending per-domain merge (both sides changed) awaiting the user's resolution. */
export const merge = ref<MergeContext | null>(null)
/** The cloud holds a newer revision than our baseline (another device pushed). Drives the
 *  "updates available" button state. Refreshed by the metadata-only status checks;
 *  deliberately NOT set by the cheap local interval so it needs no per-tick network. */
export const behind = ref(false)
/** Per-domain unsynced changes vs the last-synced baseline (the popover's "what changed"
 *  list). Recomputed locally (no network) on the status ticks. */
export const changes = ref<DomainDelta[]>([])
/** The pre-import "undo" snapshots, newest first (see app/backup/recovery.ts). A bounded
 *  history rather than one slot, so the copy protecting one destructive action can't be
 *  silently clobbered by the next. */
export const recoveries = ref<RecoverySnapshot[]>([])
/** The newest snapshot, or null — the common case (“undo the last thing that replaced my
 *  data”). */
export const recovery = computed<RecoverySnapshot | null>(() => recoveries.value[0] ?? null)
/** A previous restore started and never finished, so this device may be half-replaced.
 *  See wasImportTorn() — the only honest response is to point at the recovery history. */
export const importTorn = ref(false)
/** Scenario 1 — this device holds real work and the account's cloud is empty, so we're
 *  asking before seeding it. Non-null while the establish modal is open. */
export const establish = ref<{ bundle: BackupBundle; checksum: string } | null>(null)

// ---- persisted mirrors -----------------------------------------------------

export const localRevision = ref(0)
export const lastChecksum = ref<string | null>(null)
export const lastSyncedAt = ref<number | null>(null)
export const deviceId = ref('')
/** The account the baseline above belongs to. Null before the first successful sync. */
export const accountId = ref<string | null>(null)
/** Local state has un-synced changes (checksum drifted from the last-synced baseline). */
export const dirty = ref(false)

// A single in-flight operation at a time. Not a ref — it gates entry to the operations,
// it isn't rendered.
let _busy = false
export function isBusy(): boolean {
  return _busy
}
export function setBusy(v: boolean): void {
  _busy = v
}

// ---- preferences (captured from the Nuxt context on init) ------------------

let _autoSync: Ref<boolean> | null = null
let _realtime: Ref<boolean> | null = null
let _syncSecrets: Ref<boolean> | null = null

export function setSyncPrefs(auto: Ref<boolean>, realtime: Ref<boolean>, secrets: Ref<boolean>): void {
  _autoSync = auto
  _realtime = realtime
  _syncSecrets = secrets
}

export function secretsOn(): boolean {
  return _syncSecrets?.value ?? false
}
export function autoOn(): boolean {
  return _autoSync?.value ?? false
}
/** Realtime sync (default ON): drives instant cross-tab propagation + cross-device
 *  auto-push on edit + auto-live-pull. Falls back to the plain mirror before init. */
export function realtimeOn(): boolean {
  return _realtime?.value ?? realtimeSyncEnabled()
}

// ---- setters ---------------------------------------------------------------

export function setStatus(s: SyncStatus): void {
  status.value = s
  _busy = s === 'syncing'
  if (s !== 'error') error.value = null
}

export function setLocalState(rev: number, checksum: string | null): void {
  localRevision.value = rev
  lastChecksum.value = checksum
  if (!import.meta.client) return
  localStorage.setItem(REV_KEY, String(rev))
  if (checksum) localStorage.setItem(CHECKSUM_KEY, checksum)
  else localStorage.removeItem(CHECKSUM_KEY)
}

/** Tag the current baseline with the account it belongs to. Called at every point that
 *  records a fresh baseline (push, adopt, pull) so a later sign-in can tell "same account
 *  → fast-forward" from "different account → treat as first link". */
export function setSyncAccount(id: string | null): void {
  accountId.value = id
  if (!import.meta.client) return
  if (id) localStorage.setItem(ACCOUNT_KEY, id)
  else localStorage.removeItem(ACCOUNT_KEY)
}

/** The account-scoped baseline for `decideReconcile`: the stored revision/checksum are
 *  only trustworthy when they belong to the account we're signed into now. For any other
 *  account they're ignored (revision 0 / no checksum) so a cross-account sign-in is
 *  treated as an unlinked first link, never a silent fast-forward. */
export function baselineFor(id: string): { revision: number; checksum: string | null } {
  return accountId.value === id
    ? { revision: localRevision.value, checksum: lastChecksum.value }
    : { revision: 0, checksum: null }
}

export function touchSynced(): void {
  lastSyncedAt.value = Date.now()
  dirty.value = false
  if (import.meta.client) localStorage.setItem(LAST_KEY, String(lastSyncedAt.value))
}

/** Persist the last-synced BASELINE fingerprint (the 3-way-merge ancestor + the diff
 *  source for the Save popover) and reset the derived "changed / behind" signals. Call at
 *  every point that records a fresh baseline — push, adopt, pull, merge — passing the
 *  UNSEALED bundle now agreed with the cloud. */
export function recordBaseline(bundle: BackupBundle, account: string, revision: number): void {
  const base = fingerprint(bundle, account, revision)
  saveBaseline(base)
  changes.value = diffAgainstBaseline(bundle, base) // all-unchanged now
  behind.value = false
}

export function fail(e: unknown): void {
  error.value = e instanceof Error ? e.message : String(e ?? 'Sync failed')
  status.value = 'error'
  _busy = false
  notify({ level: 'error', title: 'Sync failed', description: error.value })
}

/** Dismiss the merge sheet without resolving — snooze re-prompts for this tab session. */
export function cancelMerge(): void {
  merge.value = null
  snoozeReconcile()
  setStatus('idle')
}

// ---- init ------------------------------------------------------------------

/** Hydrate the persisted mirrors from localStorage and mint a device id on first run. */
export function hydrateFromStorage(): void {
  if (!import.meta.client) return
  localRevision.value = Number(localStorage.getItem(REV_KEY) || '0') || 0
  lastChecksum.value = localStorage.getItem(CHECKSUM_KEY)
  accountId.value = localStorage.getItem(ACCOUNT_KEY)
  const last = localStorage.getItem(LAST_KEY)
  lastSyncedAt.value = last ? Number(last) : null
  let dev = localStorage.getItem(DEVICE_KEY)
  if (!dev) {
    dev = crypto.randomUUID()
    localStorage.setItem(DEVICE_KEY, dev)
  }
  deviceId.value = dev
}

/** Re-read the bookkeeping another tab on this device just wrote (the `storage` event).
 *  Adopting a sibling tab's push keeps us from seeing ourselves as dirty and redundantly
 *  re-pushing the same content. */
export function rehydrateBookkeeping(): void {
  if (!import.meta.client) return
  localRevision.value = Number(localStorage.getItem(REV_KEY) || '0') || 0
  lastChecksum.value = localStorage.getItem(CHECKSUM_KEY)
  accountId.value = localStorage.getItem(ACCOUNT_KEY)
  const l = localStorage.getItem(LAST_KEY)
  lastSyncedAt.value = l ? Number(l) : null
}

/** Clear the transient runtime state on sign-out. Deliberately KEEPS local data and the
 *  account-scoped baseline — preserving it is what lets a RETURNING sign-in to the SAME
 *  account fast-forward silently instead of re-prompting every time. Cross-account safety
 *  is still guaranteed by baselineFor(), which ignores a baseline belonging to anyone
 *  else. */
export function resetRuntimeState(): void {
  merge.value = null
  establish.value = null
  behind.value = false
  changes.value = []
  dirty.value = false
  setStatus('idle')
}

// ---- derived ---------------------------------------------------------------

/** Count of meaningful unsynced changes (for the button's "N unsaved" tooltip). */
export const changeCount = computed(() => changes.value.filter((c) => c.changed).length)

export const hasPendingChanges = computed(() => changes.value.some((c) => c.changed))

/** Whether the merge review modal should be open (writable for v-model:open). */
export const mergeOpen = computed({
  get: () => merge.value != null,
  set: (v: boolean) => {
    if (!v) cancelMerge()
  }
})

/** Whether the establish (seed-the-cloud) modal is open. Read-only from the UI's side:
 *  closing it is a DECISION, so the sheet routes through confirmEstablish/dismissEstablish
 *  rather than flipping this — otherwise an Esc keypress would silently mean "no, never
 *  ask again". */
export const establishOpen = computed(() => establish.value != null)

/** The git-like state the header Save button renders. Takes `isSignedIn` as an argument
 *  rather than reading the session module, so this file stays free of the auth import. */
export function syncStateFor(isSignedIn: boolean): SyncState {
  if (!isSignedIn) return 'signed-out'
  if (status.value === 'error') return 'error'
  if (status.value === 'syncing') return 'syncing'
  if (merge.value) return 'diverged'
  const changed = hasPendingChanges.value
  if (changed && behind.value) return 'diverged'
  if (changed) return 'unsaved'
  if (behind.value) return 'updates'
  return 'clean'
}
