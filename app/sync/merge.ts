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
import { DOMAIN_ORDER, domainHashes, pickLocal, pickEphemeralLocal, classifyLocalKey, type SyncDomain } from './domains'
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

  // Thumbnails follow their widget (keyed by widgetId), filtered to survivors so a merge
  // doesn't leave previews for widgets that no longer exist. They were previously OMITTED
  // from this object entirely, so every merge silently wiped every rendered preview on the
  // device — invisible until you looked at the library.
  const thumbs = unionItems((l.thumbnails as Any[]) ?? [], (c.thumbnails as Any[]) ?? [], 'widgetId').filter((t) =>
    surviving.has(idOf(t, 'widgetId'))
  )

  return {
    widgets,
    library,
    groups,
    state,
    links,
    thumbnails: thumbs,
    logs: unionItems((l.logs as Any[]) ?? [], (c.logs as Any[]) ?? [], 'versionId'),
    usage: unionItems((l.usage as Any[]) ?? [], (c.usage as Any[]) ?? [], 'id')
  } as WidgetDbDump
}

// ---- structural merge of the workspace tree --------------------------------

/** The persisted layout blob: `{schemaVersion, workspaces:[{id, dashboards:[{id, widgets, groups}]}]}`. */
const WORKSPACES_KEY = 'nexow:workspaces:v1'

/** Union two id-keyed arrays, recursing with `mergeChild` when BOTH sides have the id. */
function unionById(localArr: Any[], cloudArr: Any[], mergeChild?: (l: Any, c: Any) => Any): Any[] {
  const cloudMap = new Map<string, Any>()
  for (const x of cloudArr ?? []) { const id = idOf(x, 'id'); if (id != null) cloudMap.set(id, x) }
  const out: Any[] = []
  const seen = new Set<string>()
  for (const l of localArr ?? []) {
    const id = idOf(l, 'id')
    if (id == null) { out.push(l); continue }
    seen.add(id)
    const c = cloudMap.get(id)
    out.push(c && mergeChild ? mergeChild(l, c) : l) // same id on both sides → local wins
  }
  // Whatever only the cloud has is ADDED, never dropped.
  for (const c of cloudArr ?? []) {
    const id = idOf(c, 'id')
    if (id != null && !seen.has(id)) out.push(c)
  }
  return out
}

/**
 * Structurally merge the workspace tree instead of picking a side.
 *
 * This is what makes a silent auto-merge safe. Taking the layout blob whole from one side —
 * which is all a domain-level choice can do — silently DELETES every screen and workspace the
 * other side had. Two devices that each made a screen would lose one of them, permanently, with
 * no conflict ever reported. Here the tree is unioned by id at all three levels
 * (workspace → dashboard → widget/group), so a merge only ever ADDS.
 *
 * Where both sides hold the same id, local wins — that item is a genuine conflict and the
 * caller decides whether to surface it. Nothing is lost either way: the cloud's version is
 * still in the cloud snapshot, and the pre-merge local state is in the recovery history.
 */
export function mergeWorkspacesBlob(localJson: string, cloudJson: string): string {
  try {
    const l = JSON.parse(localJson) as Any
    const c = JSON.parse(cloudJson) as Any
    if (!l?.workspaces || !c?.workspaces) return localJson
    const workspaces = unionById(l.workspaces, c.workspaces, (lw, cw) => ({
      ...lw,
      dashboards: unionById(lw.dashboards ?? [], cw.dashboards ?? [], (ld, cd) => ({
        ...ld,
        widgets: unionById(ld.widgets ?? [], cd.widgets ?? []),
        groups: unionById(ld.groups ?? [], cd.groups ?? [])
      }))
    }))
    return JSON.stringify({ ...l, schemaVersion: l.schemaVersion ?? c.schemaVersion, workspaces })
  } catch {
    return localJson // unparseable on either side — don't invent a tree, keep this device's
  }
}

/**
 * 3-way merge the durable `local` map KEY BY KEY.
 *
 * Settings and layout used to be resolved a whole domain at a time, so "both sides changed
 * something under settings" meant adopting one side's ENTIRE map — dropping the other's theme,
 * language, and workspace tree wholesale. Per key:
 *
 *   - identical            → take it
 *   - only one side moved  → take that side (a key the baseline had and one side dropped is a
 *                            respected DELETION, not an absence to be refilled)
 *   - both sides moved     → structurally merge the workspace tree; otherwise local wins
 *   - no baseline          → treat a differing key as both-moved (the first-link case)
 *
 * Ephemeral device chrome is always kept from local — a remote must never reorder this tab's
 * panels.
 */
export function mergeLocalMap(
  baseKeys: Record<string, string> | undefined,
  local: Record<string, string>,
  cloud: Record<string, string>,
  hash: (v: string) => string
): Record<string, string> {
  const out: Record<string, string> = { ...pickEphemeralLocal(local ?? {}) }
  const durable = (m: Record<string, string>) =>
    Object.entries(m ?? {}).filter(([k]) => classifyLocalKey(k) !== 'ephemeral')

  const localMap = new Map(durable(local))
  const cloudMap = new Map(durable(cloud))

  for (const key of new Set([...localMap.keys(), ...cloudMap.keys(), ...Object.keys(baseKeys ?? {})])) {
    const lv = localMap.get(key)
    const cv = cloudMap.get(key)
    if (lv === cv) {
      if (lv !== undefined) out[key] = lv
      continue // both dropped it, or both agree
    }
    const bh = baseKeys?.[key]
    const lh = lv === undefined ? undefined : hash(lv)
    const ch = cv === undefined ? undefined : hash(cv)
    const localMoved = lh !== bh
    const cloudMoved = ch !== bh

    if (localMoved && !cloudMoved) {
      if (lv !== undefined) out[key] = lv // local edited (or deleted) it; cloud is stale
      continue
    }
    if (cloudMoved && !localMoved) {
      if (cv !== undefined) out[key] = cv // cloud edited (or deleted) it; local is stale
      continue
    }
    // Both moved (or there's no baseline to tell). One side missing → keep the side that has
    // it: an add on one side beats a not-yet-seen absence on the other.
    if (lv === undefined) { if (cv !== undefined) out[key] = cv; continue }
    if (cv === undefined) { out[key] = lv; continue }
    // Both present and different. The workspace tree is the one blob we can merge properly
    // rather than sacrifice half of.
    out[key] = key === WORKSPACES_KEY ? mergeWorkspacesBlob(lv, cv) : lv
  }
  return out
}

/**
 * Assemble a merged bundle. Ephemeral device chrome is always kept from local. The result is a
 * PLAINTEXT (unsealed) BackupBundle ready for buildSnapshot/checksum + push. `includesSecrets`
 * follows the LOCAL device's policy; the caller forces the connections choice to 'local' when
 * credential sync is off, so a secrets-off device never adopts the cloud's credentials.
 *
 * When `itemChoices` is supplied the widgets domain is merged per-ITEM instead of taken whole
 * from one side; the domain-level `choices.widgets` is then ignored. Likewise, when `baseKeys`
 * is supplied the `local` map is merged per-KEY (and the workspace tree structurally) instead
 * of taken whole — which is what lets a merge run silently without deleting the other side's
 * screens. The explicit layout/settings choices still win when the user picks a side by hand
 * in the sheet.
 */
export function buildMergedBundle(
  local: BackupBundle,
  cloud: BackupBundle,
  choices: Record<SyncDomain, DomainChoice>,
  itemChoices?: WidgetItemChoices,
  opts?: { baseKeys?: Record<string, string>; hash?: (v: string) => string; autoLocal?: boolean }
): BackupBundle {
  const widgetsSrc = choices.widgets === 'cloud' ? cloud : local
  const connSrc = choices.connections === 'cloud' ? cloud : local
  const layoutSrc = choices.layout === 'cloud' ? cloud : local
  const settingsSrc = choices.settings === 'cloud' ? cloud : local

  const mergedLocal: Record<string, string> = opts?.autoLocal && opts.hash
    ? mergeLocalMap(opts.baseKeys, local.local ?? {}, cloud.local ?? {}, opts.hash)
    : {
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
