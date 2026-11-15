// Custom-panel persistence: one localStorage key per panel (`nexow-custom-panel-<uuid>`).
//
// A custom panel is a widget promoted to a top-level side panel — the record here
// is only the panel's identity card (which forked widget it hosts, its name, its
// icon). The widget itself lives in the normal widget stores (head + versions +
// chat), exactly like any other widget; nothing here duplicates it.
//
// Why per-key: the `nexow-custom-panel-` prefix classifies as a settings doc
// (isSettingsDocKey in ~/sync/docTypes), so each panel rides cloud sync as its own
// unit — same stance as `nexow-appearance-theme-<id>` — with deletions tombstoning
// naturally via removeItem, and the whole family riding backup bundles and the
// privacy-mode move through the generic settings path.
//
// Pure storage helpers — no Vue state — so it imports cleanly into node tests.

export const CUSTOM_PANEL_KEY_PREFIX = 'nexow-custom-panel-'

/** Panel ids wear this prefix so they can never collide with a static panel id. */
export const CUSTOM_PANEL_ID_PREFIX = 'custom:'

export interface CustomPanelDef {
  /** Panel chrome id (`custom:<uuid>`) — what the strip, stack, widths and expand key on. */
  id: string
  /** The forked widget record this panel hosts. */
  widgetId: string
  /** Stable canvas source; legacy panels keep their existing fork identity. */
  sourceWidgetId?: string
  removed?: boolean
  /** User-visible name (the source widget's title at promotion time). */
  title: string
  /** Lucide icon for the strip button. */
  icon: string
  createdAt: number
  updatedAt: number
}

export function isCustomPanelId(id: string): boolean {
  return id.startsWith(CUSTOM_PANEL_ID_PREFIX)
}

export function customPanelStorageKey(id: string): string {
  return CUSTOM_PANEL_KEY_PREFIX + id.slice(CUSTOM_PANEL_ID_PREFIX.length)
}

function hasStorage(): boolean {
  return typeof localStorage !== 'undefined'
}

/** The strip shows icon-only buttons, so every panel picking the same glyph would
 *  make two panels indistinguishable. Deterministic off the id: stable across
 *  devices without storing a picker. */
const PANEL_ICONS = [
  'i-lucide-panel-right',
  'i-lucide-layout-dashboard',
  'i-lucide-gauge',
  'i-lucide-chart-line',
  'i-lucide-radar',
  'i-lucide-orbit',
  'i-lucide-shapes',
  'i-lucide-sparkles'
]

export function pickCustomPanelIcon(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return PANEL_ICONS[h % PANEL_ICONS.length]!
}

/** Clamp an arbitrary parsed record into a well-formed CustomPanelDef (or reject
 *  it). Synced/hand-edited data flows through here, so nothing malformed can
 *  reach the panel chrome. */
export function sanitizeStoredCustomPanel(input: unknown): CustomPanelDef | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const o = input as Record<string, unknown>
  if (typeof o.id !== 'string' || !isCustomPanelId(o.id)) return null
  if (typeof o.widgetId !== 'string' || !o.widgetId) return null
  if (typeof o.title !== 'string' || !o.title.trim()) return null
  return {
    id: o.id,
    widgetId: o.widgetId,
    ...(typeof o.sourceWidgetId === 'string' && o.sourceWidgetId ? { sourceWidgetId: o.sourceWidgetId } : {}),
    ...(o.removed === true ? { removed: true } : {}),
    title: o.title,
    icon: typeof o.icon === 'string' && o.icon.startsWith('i-') ? o.icon : pickCustomPanelIcon(o.id),
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0
  }
}

/** All stored panels, oldest first (creation order = a stable strip order).
 *  Malformed records are skipped. */
export function listStoredCustomPanels(): CustomPanelDef[] {
  if (!hasStorage()) return []
  const out: CustomPanelDef[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(CUSTOM_PANEL_KEY_PREFIX)) continue
    let parsed: unknown
    try { parsed = JSON.parse(localStorage.getItem(key) ?? 'null') } catch { continue }
    const def = sanitizeStoredCustomPanel(parsed)
    // The record's own id must match the key suffix — a hand-edited key would
    // otherwise resurrect the same panel under two ids.
    if (def && customPanelStorageKey(def.id) === key) out.push(def)
  }
  return out.sort((a, b) => a.createdAt - b.createdAt)
}

export function putStoredCustomPanel(def: CustomPanelDef): void {
  if (!hasStorage()) return
  try { localStorage.setItem(customPanelStorageKey(def.id), JSON.stringify(def)) } catch {}
}

export function removeStoredCustomPanel(id: string): void {
  if (!hasStorage()) return
  try { localStorage.removeItem(customPanelStorageKey(id)) } catch {}
}
