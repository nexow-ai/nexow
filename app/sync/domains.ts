// Domain model for cloud sync: split a snapshot into the four buckets a user
// actually reasons about — widgets, layout, settings, connections — plus the
// low-level content hashing the baseline / diff / merge layers build on.
//
// The split is UX-only: the sync PAYLOAD is still the whole BackupBundle moved by
// the checksum + revision core (app/sync/index.ts). These hashes drive the "what
// changed" popover and the per-domain merge sheet; they intentionally IGNORE
// high-churn telemetry (widget logs / usage / runtime state) so the Save button
// reflects a real edit, not a background data refresh.
//
// Pure module (only type imports) so it unit-tests in a node env like reconcile.ts.

import type { BackupBundle } from '~/backup'

export type SyncDomain = 'widgets' | 'layout' | 'settings' | 'connections'

/** Fixed display order — matches the popover and the merge sheet. */
export const DOMAIN_ORDER: SyncDomain[] = ['widgets', 'layout', 'settings', 'connections']

// Which owned localStorage keys are the durable "layout" tree vs user "settings".
// Everything else the bundle carries (panel open/close, drag/selection state,
// splash / welcome dismissals, per-widget view state, undo/redo lengths) is
// EPHEMERAL device chrome: excluded from the change summary and always kept from the
// LOCAL device on a merge (a remote must never clobber this tab's panel state).
const LAYOUT_KEYS = new Set(['nexow:workspaces:v1', 'nexow:dashboards:v2', 'nexow-workspaces'])
const SETTINGS_KEYS = new Set([
  'nexow-theme',
  'nexow-settings',
  'nexow-locale',
  'nexow-shortcut-overrides',
  'nexow-toolbar-hidden',
  'nexow-toolbar-offset',
  'nexow-header-autohide',
  'nexow-canvas-size',
  // Deliberate user preferences, not device chrome — they must follow the user across
  // devices. Both are also the reason this list is load-bearing twice over: since
  // bundleChecksum defers to classifyLocalKey, a pref misfiled as `ephemeral` doesn't
  // just go missing from the change popover, it stops counting as an edit and so never
  // triggers a sync at all.
  'nexow-resize-neighbors', // cascade-resize behavior (composables/settings/useWidgetBehavior)
  'nexow-copilot-crt' // copilot CRT skin
])

export type LocalDomain = 'layout' | 'settings'

/** Classify an owned localStorage key into the layout / settings domain, or mark it
 *  ephemeral device chrome. `nexow-sync-*` never reaches here (excluded from bundles). */
export function classifyLocalKey(key: string): LocalDomain | 'ephemeral' {
  if (LAYOUT_KEYS.has(key)) return 'layout'
  if (SETTINGS_KEYS.has(key)) return 'settings'
  if (key.startsWith('nexow-appearance')) return 'settings'
  if (key.startsWith('nexow-panels-')) return 'settings'
  if (key.startsWith('nexow-ai-')) return 'settings'
  if (key.startsWith('nexow-workspace-rail-')) return 'settings'
  if (key.endsWith('-direct')) return 'settings' // nexow:polygon-direct, nexow:oanda-direct, …
  return 'ephemeral'
}

/** The subset of a bundle's `local` map belonging to one persisted domain. */
export function pickLocal(local: Record<string, string>, domain: LocalDomain): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(local ?? {})) {
    if (classifyLocalKey(k) === domain) out[k] = v
  }
  return out
}

/** The ephemeral (device-chrome) subset — always kept from the local device on merge. */
export function pickEphemeralLocal(local: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(local ?? {})) {
    if (classifyLocalKey(k) === 'ephemeral') out[k] = v
  }
  return out
}

// ---- hashing ---------------------------------------------------------------

/** Deterministic JSON (sorted object keys) — identical content stringifies the same
 *  regardless of enumeration order. Local copy (not imported from ~/sync) so this
 *  module stays free of the transport module's runtime import graph. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

/** cyrb53 — fast, well-distributed non-cryptographic hash. Change-detection only
 *  (NOT a security boundary), so a synchronous 53-bit hash beats fanning
 *  crypto.subtle across hundreds of widget records. */
export function hashString(str: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0)
  return n.toString(36)
}

function hashValue(v: unknown): string {
  return hashString(stableStringify(v))
}

/**
 * A bundle's top-level collections (widgets, library, groups, links, connections, secrets) are
 * SETS keyed by id — their array order is an artifact of where the array came from, never
 * content. IndexedDB hands them back in primary-key order; a merge hands them back in union
 * order (ours, then theirs). Hashing them as sequences made those two views of *identical*
 * content hash differently, so a device came out of every merge looking dirty and immediately
 * pushed a redundant snapshot. Sort before hashing and the two views agree.
 *
 * Only the TOP-LEVEL collections are canonicalised. Order inside a record (a widget's `versions`
 * list, say) is content and is left alone.
 */
export function canonicalList<T>(items: readonly T[] | undefined): T[] {
  const keyed = (items ?? []).map((item) => {
    const o = item as { id?: unknown; widgetId?: unknown } | null
    const id = typeof o?.id === 'string' ? o.id : typeof o?.widgetId === 'string' ? o.widgetId : null
    // No id → fall back to the item's own content, which is still deterministic and still
    // order-independent. Two distinct items can't collide into one; they only sort together.
    return { item, key: id ?? stableStringify(item) }
  })
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return keyed.map((k) => k.item)
}

/** Per-widget content hash keyed by widgetId (the durable widget record). */
export function widgetHashes(bundle: BackupBundle): Record<string, string> {
  const out: Record<string, string> = {}
  for (const w of bundle.widgets?.widgets ?? []) out[w.widgetId] = hashValue(w)
  return out
}

/** Per-connection content hash keyed by connection id. */
export function connectionHashes(bundle: BackupBundle): Record<string, string> {
  const out: Record<string, string> = {}
  for (const c of bundle.connections ?? []) out[c.id] = hashValue(c)
  return out
}

/** Per-library-entry content hash keyed by id (for per-item widget-domain merge). */
export function libraryHashes(bundle: BackupBundle): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of bundle.widgets?.library ?? []) {
    const id = (e as { id?: string })?.id
    if (id) out[id] = hashValue(e)
  }
  return out
}

/** Per-group-entry content hash keyed by id (for per-item widget-domain merge). */
export function groupHashes(bundle: BackupBundle): Record<string, string> {
  const out: Record<string, string> = {}
  for (const g of bundle.widgets?.groups ?? []) {
    const id = (g as { id?: string })?.id
    if (id) out[id] = hashValue(g)
  }
  return out
}

/** Per-KEY hash of the durable (non-ephemeral) `local` entries.
 *
 *  The baseline needs this to 3-way merge settings/layout the way it already 3-way merges
 *  widgets: per item, not per bucket. Without it, "both sides changed something in settings"
 *  could only be resolved by taking one side's ENTIRE settings map — silently dropping the
 *  other side's theme, language, or (much worse) its whole workspace tree. */
export function localKeyHashes(bundle: BackupBundle): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(bundle.local ?? {})) {
    if (classifyLocalKey(k) === 'ephemeral') continue
    out[k] = hashValue(v)
  }
  return out
}

/** Content hash for each of the four domains. Excludes widget logs / usage / runtime
 *  state (telemetry churn) so a domain only reads as "changed" on a real edit. */
export function domainHashes(bundle: BackupBundle): Record<SyncDomain, string> {
  const w = bundle.widgets
  return {
    widgets: hashValue({
      widgets: widgetHashes(bundle),
      library: canonicalList(w?.library),
      groups: canonicalList(w?.groups),
      links: canonicalList(w?.links)
    }),
    layout: hashValue(pickLocal(bundle.local ?? {}, 'layout')),
    settings: hashValue(pickLocal(bundle.local ?? {}, 'settings')),
    connections: hashValue({ connections: connectionHashes(bundle), secrets: canonicalList(bundle.secrets) })
  }
}
