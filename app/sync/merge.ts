// Domain-level 3-way merge for cloud sync.
//
// When both this device and the cloud changed since the last-synced baseline, we
// resolve at the granularity of the four domains (widgets / layout / settings /
// connections): a domain only ONE side touched is auto-taken from that side; a
// domain BOTH sides touched is a conflict the user resolves by picking a side in the
// merge sheet. Ephemeral device chrome is always kept local.
//
// Deletions survive by construction: with a baseline ancestor, a domain that one
// side removed content from and the other left untouched classifies as *-only and is
// taken from the changed side, so the deletion is NOT resurrected.
//
// Pure module (type imports + the domain helpers) — unit-tested like decideReconcile.

import type { BackupBundle } from '~/backup'
import type { WidgetDbDump } from '~/widgets/db'
import { DOMAIN_ORDER, domainHashes, pickLocal, pickEphemeralLocal, type SyncDomain } from './domains'
import type { SyncBaseline } from './baseline'

export type DomainState = 'unchanged' | 'local-only' | 'cloud-only' | 'conflict'
export type DomainChoice = 'local' | 'cloud'

/** The id-keyed collections inside the widgets domain that support per-ITEM merge. */
export type WidgetItemCollection = 'widgets' | 'library' | 'groups'
/** The three per-item collections, for iteration. */
export const WIDGET_ITEM_COLLECTIONS: WidgetItemCollection[] = ['widgets', 'library', 'groups']
/** Per-item side choices for the widgets domain (keyed by item id within each collection). */
export type WidgetItemChoices = Record<WidgetItemCollection, Record<string, DomainChoice>>
/** Per-item states for the widgets domain (keyed by item id within each collection). */
export type WidgetItemStates = Record<WidgetItemCollection, Record<string, DomainState>>

// Mirror app/backup BUNDLE_FORMAT / BUNDLE_VERSION as literals so this module stays
// free of the backup module's runtime import graph (keeps it node-pure). Kept in
// sync with app/backup/index.ts.
const BUNDLE_FORMAT = 'nexow-backup' as const
const BUNDLE_VERSION = 1
const EMPTY_WIDGETS = { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] }

/**
 * Classify each domain as unchanged / local-only / cloud-only / conflict via a 3-way
 * compare against the shared baseline. A null baseline (a genuine first link with no
 * common ancestor) can't tell who is authoritative, so every DIFFERING domain is a
 * conflict.
 */
export function classifyDomains(
  base: SyncBaseline | null,
  local: BackupBundle,
  cloud: BackupBundle
): Record<SyncDomain, DomainState> {
  const lh = domainHashes(local)
  const ch = domainHashes(cloud)
  const out = {} as Record<SyncDomain, DomainState>
  for (const d of DOMAIN_ORDER) {
    if (lh[d] === ch[d]) {
      out[d] = 'unchanged'
      continue
    }
    if (!base) {
      out[d] = 'conflict'
      continue
    }
    const localChanged = lh[d] !== base.domains[d]
    const cloudChanged = ch[d] !== base.domains[d]
    out[d] =
      localChanged && cloudChanged
        ? 'conflict'
        : localChanged
          ? 'local-only'
          : cloudChanged
            ? 'cloud-only'
            : 'unchanged'
  }
  return out
}

/**
 * 3-way classify each ITEM in an id-keyed collection (widgets / library / groups),
 * from the last-synced baseline's per-item hashes. Same semantics as classifyDomains
 * but per id — a deletion (present in base, gone on one side) reads as a change on
 * that side, so it auto-resolves (or conflicts) instead of resurrecting. A missing
 * baseline map (never synced / pre-phase-2) → any item that differs is a conflict.
 */
export function classifyItems(
  base: Record<string, string> | undefined,
  local: Record<string, string>,
  cloud: Record<string, string>
): Record<string, DomainState> {
  const b = base ?? {}
  const ids = new Set([...Object.keys(b), ...Object.keys(local), ...Object.keys(cloud)])
  const out: Record<string, DomainState> = {}
  for (const id of ids) {
    const lh = local[id]
    const ch = cloud[id]
    if (lh === ch) {
      out[id] = 'unchanged'
      continue
    }
    const bh = b[id]
    const localChanged = lh !== bh
    const cloudChanged = ch !== bh
    out[id] = localChanged && cloudChanged ? 'conflict' : localChanged ? 'local-only' : cloudChanged ? 'cloud-only' : 'unchanged'
  }
  return out
}

/** The side to auto-take for a NON-conflict domain (the caller supplies explicit
 *  choices for conflicts). cloud-only → cloud; everything else → local. */
export function autoChoice(state: DomainState): DomainChoice {
  return state === 'cloud-only' ? 'cloud' : 'local'
}

/** Auto per-item choices for one collection (caller overrides conflicts from the UI). */
export function defaultItemChoices(states: Record<string, DomainState>): Record<string, DomainChoice> {
  const out: Record<string, DomainChoice> = {}
  for (const [id, state] of Object.entries(states)) out[id] = autoChoice(state)
  return out
}

/** Default per-domain choices: auto-resolve non-conflicts, default conflicts to local
 *  (the merge sheet lets the user flip each conflicting domain). */
export function defaultChoices(states: Record<SyncDomain, DomainState>): Record<SyncDomain, DomainChoice> {
  const out = {} as Record<SyncDomain, DomainChoice>
  for (const d of DOMAIN_ORDER) out[d] = autoChoice(states[d])
  return out
}

/**
 * True when at least one domain (or, for a conflicting widgets domain, one per-ITEM
 * entry) is a genuine 'conflict' — i.e. BOTH sides changed it from the shared baseline.
 * A merge only needs the user when this holds; otherwise every difference auto-resolves
 * (one-sided changes) and the caller can converge without a prompt. When the widgets
 * domain conflicts but per-item states are supplied, we defer to the items: a whole-
 * domain hash conflict often decomposes into disjoint per-item edits that don't actually
 * clash. Missing item states for a conflicting widgets domain → treat as a conflict.
 */
export function hasGenuineConflict(
  states: Record<SyncDomain, DomainState>,
  itemStates?: WidgetItemStates
): boolean {
  for (const d of DOMAIN_ORDER) {
    if (d === 'widgets') continue
    if (states[d] === 'conflict') return true
  }
  if (states.widgets !== 'conflict') return false
  if (!itemStates) return true
  for (const col of WIDGET_ITEM_COLLECTIONS) {
    for (const s of Object.values(itemStates[col])) {
      if (s === 'conflict') return true
    }
  }
  return false
}

// ---- per-item widget-domain merge ------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const idOf = (x: Any, key: string): string | undefined => (x && typeof x === 'object' ? x[key] : undefined)

/** Take each item by id from its chosen side; an item absent on the chosen side is a
 *  respected deletion (dropped). A missing choice defaults to local. */
function pickItems(localArr: Any[], cloudArr: Any[], key: string, choices: Record<string, DomainChoice>): Any[] {
  const localMap = new Map<string, Any>()
  const cloudMap = new Map<string, Any>()
  for (const x of localArr) { const id = idOf(x, key); if (id != null) localMap.set(id, x) }
  for (const x of cloudArr) { const id = idOf(x, key); if (id != null) cloudMap.set(id, x) }
  const out: Any[] = []
  for (const id of new Set([...localMap.keys(), ...cloudMap.keys()])) {
    const item = (choices[id] === 'cloud' ? cloudMap : localMap).get(id)
    if (item) out.push(item) // absent on the chosen side → deletion respected
  }
  return out
}

/** Union two id-keyed arrays, local wins on collision; id-less items kept as-is. */
function unionItems(localArr: Any[], cloudArr: Any[], key: string): Any[] {
  const seen = new Set<string>()
  const out: Any[] = []
  for (const x of [...localArr, ...cloudArr]) {
    const id = idOf(x, key)
    if (id != null) {
      if (seen.has(id)) continue
      seen.add(id)
    }
    out.push(x)
  }
  return out
}

/**
 * Merge the widgets domain at the ITEM level: widgets / library / groups are each
 * assembled per-id from the chosen side (auto-resolved when only one side touched an
 * item, user-chosen on a conflict). A widget's runtime state and its links follow the
 * widget's side; links are filtered to pairs whose endpoints both survive so none
 * dangle. Logs/usage are telemetry → unioned (append-only, never lost).
 */
export function mergeWidgetsDomain(local: WidgetDbDump, cloud: WidgetDbDump, choices: WidgetItemChoices): WidgetDbDump {
  const l = local ?? EMPTY_WIDGETS
  const c = cloud ?? EMPTY_WIDGETS
  const widgets = pickItems(l.widgets ?? [], c.widgets ?? [], 'widgetId', choices.widgets)
  const library = pickItems(l.library ?? [], c.library ?? [], 'id', choices.library)
  const groups = pickItems(l.groups ?? [], c.groups ?? [], 'id', choices.groups)

  const surviving = new Set(widgets.map((w) => idOf(w, 'widgetId')))
  const localState = new Map<string, Any>()
  const cloudState = new Map<string, Any>()
  for (const s of l.state ?? []) { const id = idOf(s, 'widgetId'); if (id != null) localState.set(id, s) }
  for (const s of c.state ?? []) { const id = idOf(s, 'widgetId'); if (id != null) cloudState.set(id, s) }
  const state: Any[] = []
  for (const id of surviving) {
    if (id == null) continue
    const preferCloud = choices.widgets[id] === 'cloud'
    const rec = (preferCloud ? cloudState : localState).get(id) ?? localState.get(id) ?? cloudState.get(id)
    if (rec) state.push(rec)
  }

  const links = unionItems((l.links as Any[]) ?? [], (c.links as Any[]) ?? [], 'id').filter(
    (link) => surviving.has(idOf(link, 'sourceWidgetId')) && surviving.has(idOf(link, 'targetWidgetId'))
  )

  return {
    widgets,
    library,
    groups,
    state,
    links,
    logs: unionItems((l.logs as Any[]) ?? [], (c.logs as Any[]) ?? [], 'versionId'),
    usage: unionItems((l.usage as Any[]) ?? [], (c.usage as Any[]) ?? [], 'id')
  } as WidgetDbDump
}

/**
 * Assemble a merged bundle from per-domain source choices. Ephemeral device chrome is
 * always kept from local. The result is a PLAINTEXT (unsealed) BackupBundle ready for
 * buildSnapshot/checksum + push. `includesSecrets` follows the LOCAL device's policy;
 * the caller forces the connections choice to 'local' when credential sync is off, so
 * a secrets-off device never adopts the cloud's credentials.
 *
 * When `itemChoices` is supplied the widgets domain is merged per-ITEM (phase 2) instead
 * of taken whole from one side; the domain-level `choices.widgets` is then ignored.
 */
export function buildMergedBundle(
  local: BackupBundle,
  cloud: BackupBundle,
  choices: Record<SyncDomain, DomainChoice>,
  itemChoices?: WidgetItemChoices
): BackupBundle {
  const widgetsSrc = choices.widgets === 'cloud' ? cloud : local
  const connSrc = choices.connections === 'cloud' ? cloud : local
  const layoutSrc = choices.layout === 'cloud' ? cloud : local
  const settingsSrc = choices.settings === 'cloud' ? cloud : local

  const mergedLocal: Record<string, string> = {
    ...pickEphemeralLocal(local.local ?? {}),
    ...pickLocal(layoutSrc.local ?? {}, 'layout'),
    ...pickLocal(settingsSrc.local ?? {}, 'settings')
  }

  return {
    format: BUNDLE_FORMAT,
    bundleVersion: BUNDLE_VERSION,
    exportedAt: 0,
    includesSecrets: local.includesSecrets,
    local: mergedLocal,
    widgets: itemChoices
      ? mergeWidgetsDomain(local.widgets, cloud.widgets, itemChoices)
      : widgetsSrc.widgets ?? EMPTY_WIDGETS,
    connections: connSrc.connections ?? [],
    secrets: connSrc.secrets ?? []
  }
}
