// The last-synced BASELINE: a compact per-domain + per-item fingerprint of the
// snapshot this device and the cloud last agreed on. It is the common ancestor for
// a 3-way merge (so a DELETE isn't resurrected by a naive union) and the source of
// the "what changed" list in the Save popover.
//
// It holds only HASHES — never widget code, layout or secrets — so it's small and
// safe to keep in localStorage. It lives under `nexow-sync-*`, which app/backup
// deliberately keeps OUT of the synced bundle and preserves across an importBundle,
// exactly like the other sync bookkeeping (revision / checksum / account id).
//
// Pure + a thin localStorage helper (guarded by a typeof check) so it unit-tests in
// a node env like reconcile.ts.

import type { BackupBundle } from '~/backup'
import {
  DOMAIN_ORDER,
  domainHashes,
  widgetHashes,
  connectionHashes,
  libraryHashes,
  groupHashes,
  localKeyHashes,
  type SyncDomain
} from './domains'

const BASE_KEY = 'nexow-sync-base'

export interface SyncBaseline {
  /** Account (user id) this baseline belongs to — ignored for any other account,
   *  mirroring useSync's account-scoped revision/checksum baseline. */
  accountId: string
  /** Server revision this baseline reflects. */
  revision: number
  /** Per-domain content hash of the last-synced snapshot. */
  domains: Record<SyncDomain, string>
  /** Per-widget content hash (widgetId → hash) for change counts + 3-way merge. */
  widgets: Record<string, string>
  /** Per-connection content hash (id → hash). */
  connections: Record<string, string>
  /** Per-library-entry content hash (id → hash) for per-item widget-domain merge.
   *  Optional so baselines written before phase-2 still load (treated as empty). */
  library?: Record<string, string>
  /** Per-group-entry content hash (id → hash) for per-item widget-domain merge. */
  groups?: Record<string, string>
  /** Per-KEY content hash of the durable `local` entries (layout + settings), so those
   *  domains merge key-by-key instead of whole-bucket. Optional so baselines written before
   *  this existed still load (treated as empty → a differing key reads as a conflict, which
   *  the merger then resolves structurally rather than by dropping a side). */
  localKeys?: Record<string, string>
}

export interface DomainDelta {
  domain: SyncDomain
  changed: boolean
  /** Item counts vs the baseline (widgets / connections only; 0 for layout/settings). */
  added: number
  removed: number
  modified: number
}

// A truly empty snapshot — the implicit baseline when this account has never synced
// on this device, so `diffAgainstBaseline(current, null)` reports only NON-empty
// domains as changed (not every domain).
const EMPTY_BUNDLE: BackupBundle = {
  format: 'nexow-backup',
  bundleVersion: 1,
  exportedAt: 0,
  includesSecrets: false,
  local: {},
  widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
  connections: [],
  secrets: []
}

/** Compact fingerprint of a just-synced snapshot. Pass the UNSEALED bundle (the one
 *  buildSnapshot produced) so later diffs/merges compare like-for-like. */
export function fingerprint(bundle: BackupBundle, accountId: string, revision: number): SyncBaseline {
  return {
    accountId,
    revision,
    domains: domainHashes(bundle),
    widgets: widgetHashes(bundle),
    connections: connectionHashes(bundle),
    library: libraryHashes(bundle),
    groups: groupHashes(bundle),
    localKeys: localKeyHashes(bundle)
  }
}

function countItemDelta(base: Record<string, string>, cur: Record<string, string>) {
  let added = 0
  let removed = 0
  let modified = 0
  for (const id of Object.keys(cur)) {
    if (!(id in base)) added++
    else if (base[id] !== cur[id]) modified++
  }
  for (const id of Object.keys(base)) if (!(id in cur)) removed++
  return { added, removed, modified }
}

/** Per-domain delta of the current snapshot vs the baseline. A null baseline (never
 *  synced on this account) treats the empty snapshot as the ancestor, so only
 *  non-empty domains report as changed. */
export function diffAgainstBaseline(current: BackupBundle, base: SyncBaseline | null): DomainDelta[] {
  const cur = domainHashes(current)
  const baseDomains = base?.domains ?? domainHashes(EMPTY_BUNDLE)
  return DOMAIN_ORDER.map((domain) => {
    const changed = cur[domain] !== baseDomains[domain]
    let counts = { added: 0, removed: 0, modified: 0 }
    if (domain === 'widgets') counts = countItemDelta(base?.widgets ?? {}, widgetHashes(current))
    else if (domain === 'connections') counts = countItemDelta(base?.connections ?? {}, connectionHashes(current))
    return { domain, changed, ...counts }
  })
}

/** Does the current snapshot hold any MEANINGFUL unsynced change (ignores ephemeral
 *  chrome by construction)? Drives the Save button's "unsaved" state. */
export function hasMeaningfulChanges(current: BackupBundle, base: SyncBaseline | null): boolean {
  return diffAgainstBaseline(current, base).some((d) => d.changed)
}

// ---- persistence (localStorage under nexow-sync-base) -----------------------

export function loadBaseline(): SyncBaseline | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(BASE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SyncBaseline
    return parsed && typeof parsed === 'object' && parsed.domains ? parsed : null
  } catch {
    return null
  }
}

export function saveBaseline(base: SyncBaseline): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(base))
  } catch {
    // Baseline is a best-effort cache — a quota failure just means the next diff
    // treats this account as never-synced (harmless: reports everything as changed).
  }
}

export function clearBaseline(): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(BASE_KEY)
  } catch {
    // ignore
  }
}

/** The stored baseline, but only when it belongs to the account signed in now
 *  (a cross-account baseline is ignored — treated as never-synced). */
export function baselineForAccount(accountId: string | null): SyncBaseline | null {
  const b = loadBaseline()
  return b && accountId && b.accountId === accountId ? b : null
}
