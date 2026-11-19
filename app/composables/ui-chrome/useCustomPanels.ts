// Custom panels: widgets promoted to top-level side panels ("Turn into panel" on
// the widget context menu). Each panel hosts its own FORK of the source widget —
// full version history, the whole chat thread, the thumbnail — so the panel keeps
// living even if the canvas original is edited or closed. The fork is a normal
// widget record; only the panel's identity card is stored here (see
// ~/panels/customPanelStore).
//
// The panel COUNT is the plan gate (~/billing/panelTiers: Free 1 / Lite 4 /
// Elite 12). Only creation is gated — a downgrade never breaks panels that
// already exist, it just refuses new ones until the count is back under the cap
// (the collab-seats stance).
//
// Open state is ONE per-window map under `nexow-custom-panels-open` (the `-open`
// suffix routes it to sessionStorage via windowScope, like every panel flag), so
// remote devices share the panels but not which of them are open.

import {
  createWidgetRecord, getWidgetRecord, setWidgetChat
} from '~/widgets/db'
import { canCreateCustomPanel, customPanelLimit } from '~/billing/panelTiers'
import {
  CUSTOM_PANEL_ID_PREFIX, isCustomPanelId, listStoredCustomPanels,
  pickCustomPanelIcon, putStoredCustomPanel,
  type CustomPanelDef
} from '~/panels/customPanelStore'
import { backingStore } from '~/utils/persistence/windowScope'
import type { PanelActionDef } from '~/composables/ui-chrome/usePanels'

const HIDDEN_KEY = 'nexow-custom-panel-suggestions-hidden'
const creating = new Map<string, Promise<CreateCustomPanelResult>>()
const OPEN_KEY = 'nexow-custom-panels-open'
let _initialized = false

export type CreateCustomPanelResult = 'created' | 'limit' | 'empty' | 'error'

export function useCustomPanels() {
  const catalog = useState<CustomPanelDef[]>('nexow-custom-panels', () => [])
  const panels = computed(() => catalog.value.filter(p => !p.removed))
  const removedPanels = computed(() => catalog.value.filter(p => p.removed))
  const hiddenSources = useState<string[]>(HIDDEN_KEY, () => [])
  const accountId = useAuth().userId
  // Which custom panels are open in THIS window. One map, not one key per panel,
  // so a panel created after boot needs no late key registration anywhere.
  const openMap = useState<Record<string, boolean>>(OPEN_KEY, () => ({}))
  const { tier, promptUpgrade } = usePremiumUi()
  const { copyThumbnailTo } = useWidgetThumbnails()

  if (import.meta.client && !_initialized) {
    _initialized = true
    catalog.value = listStoredCustomPanels()
    try {
      const hidden = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')
      hiddenSources.value = Array.isArray(hidden) ? hidden.filter(v => typeof v === 'string') : []
      const saved = backingStore(OPEN_KEY)?.getItem(OPEN_KEY)
      if (saved) openMap.value = JSON.parse(saved)
    }
    catch {}
    watch(openMap, (v) => {
      try { backingStore(OPEN_KEY)?.setItem(OPEN_KEY, JSON.stringify(v)) }
      catch {}
    }, { deep: true })
  }

  /** Re-read both stores — the account-switch rehydrate and the remote settings
   *  applier land here (a peer created/renamed/deleted a panel). */
  function reload() {
    catalog.value = listStoredCustomPanels()
    try {
      const hidden = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')
      hiddenSources.value = Array.isArray(hidden) ? hidden.filter(v => typeof v === 'string') : []
      const saved = backingStore(OPEN_KEY)?.getItem(OPEN_KEY)
      openMap.value = saved ? JSON.parse(saved) : {}
    }
    catch { openMap.value = {} }
  }

  function defFor(id: string): CustomPanelDef | null {
    return catalog.value.find(p => p.id === id) ?? null
  }

  /** The strip/stack-facing defs, appended after the static catalogue. `label`
   *  is the literal user title (labelKey stays the generic fallback leaf). */
  const panelDefs = computed<PanelActionDef[]>(() =>
    panels.value.map(p => ({ id: p.id, labelKey: 'customPanel', label: p.title, icon: p.icon }))
  )

  function isOpen(id: string): boolean {
    return !!openMap.value[id]
  }

  function setOpen(id: string, value: boolean) {
    if (!!openMap.value[id] === value) return
    const next = { ...openMap.value }
    if (value) next[id] = true
    else delete next[id]
    openMap.value = next
  }

  /** A stable writable ref onto one panel's open flag — what the header button
   *  and the panel shell bind to. Plain computed: safe to create outside setup. */
  function openRefFor(id: string) {
    return computed<boolean>({
      get: () => isOpen(id),
      set: v => setOpen(id, v)
    })
  }

  const limit = computed(() => customPanelLimit(tier.value))
  const atLimit = computed(() => !canCreateCustomPanel(tier.value, panels.value.length))

  /**
   * Fork `source` into a brand-new custom panel: clone the record (versions
   * re-minted, lineage identity preserved — the placeCopy recipe), carry the
   * conversation and the thumbnail, then register + open the panel. The caller
   * owns the blocked-path UX (promo toast → promptUpgrade), same as the
   * web-embed gates.
   */
  async function createFromWidget(source: { id: string; title: string }): Promise<CreateCustomPanelResult> {
    const key = `${accountId.value ?? 'local'}:${source.id}`
    const pending = creating.get(key)
    if (pending) return pending
    const task = createPanel(source)
    creating.set(key, task)
    try { return await task } finally { creating.delete(key) }
  }
  async function createPanel(source: { id: string; title: string }): Promise<CreateCustomPanelResult> {
    const owner = accountId.value
    const existing = catalog.value.find(p => p.sourceWidgetId === source.id || p.widgetId === source.id)
    if (existing) return reuse(existing, source.id)
    // A LEGACY panel has no sourceWidgetId to be found by (see legacyPanelFor), and
    // missing it here is how the same widget ended up on the strip twice. Only then
    // is a widget read needed before the cap can answer.
    const hasLegacy = catalog.value.some(p => !p.sourceWidgetId)
    if (!hasLegacy && atLimit.value) return 'limit'
    try {
      const rec = await getWidgetRecord(source.id)
      if (owner !== accountId.value) return 'error'
      if (hasLegacy) {
        const legacy = await legacyPanelFor(rec?.lineage?.id)
        if (owner !== accountId.value) return 'error'
        if (legacy) return reuse(legacy, source.id)
        if (atLimit.value) return 'limit'
      }
      // Nothing built yet — a panel would render an empty box with no way to fix it.
      if (!rec?.versions.length) return 'empty'
      const widgetId = crypto.randomUUID()
      await createWidgetRecord(
        widgetId, rec.versions, rec.activeVersionId,
        rec.meta, rec.lineage, rec.ancestry, rec.origin, undefined, rec.icon
      )
      if (rec.chat?.length) await setWidgetChat(widgetId, rec.chat)
      await copyThumbnailTo(source.id, widgetId)
      const now = Date.now()
      const id = CUSTOM_PANEL_ID_PREFIX + crypto.randomUUID()
      const def: CustomPanelDef = {
        id,
        widgetId,
        sourceWidgetId: source.id,
        title: source.title.trim() || 'Widget',
        icon: pickCustomPanelIcon(id),
        createdAt: now,
        updatedAt: now
      }
      if (owner !== accountId.value) return 'error'
      putStoredCustomPanel(def)
      catalog.value = [...catalog.value, def]
      showSuggestion(source.id)
      setOpen(id, true)
      return 'created'
    }
    catch (err) {
      console.warn('[nexow] turn-into-panel failed', err)
      return 'error'
    }
  }

  /** The widget already has a panel (possibly a removed one): bring THAT one back
   *  and open it, rather than forking a second. Also stamps the source on a legacy
   *  record, so the next lookup finds it without reading any widget. */
  function reuse(existing: CustomPanelDef, sourceId: string): CreateCustomPanelResult {
    if (existing.removed && atLimit.value) return 'limit'
    const restored: CustomPanelDef = { ...existing, removed: false, updatedAt: Date.now() }
    if (!restored.sourceWidgetId && restored.widgetId !== sourceId) restored.sourceWidgetId = sourceId
    putStoredCustomPanel(restored)
    catalog.value = catalog.value.map(p => p.id === existing.id ? restored : p)
    showSuggestion(sourceId)
    setOpen(existing.id, true)
    return 'created'
  }

  /**
   * Panels created before `sourceWidgetId` existed remember only their FORK, so the
   * by-id lookup can never tie them back to the canvas widget they came from — and
   * "Turn into panel" on that widget forked it again, leaving two panels with the
   * same name on the strip. The fork keeps its source's lineage id (createPanel
   * passes `rec.lineage` through), which is the one link left: a legacy panel whose
   * fork shares the source's lineage IS this widget's panel. A live one wins over a
   * removed one. Records without a lineage simply don't match.
   */
  async function legacyPanelFor(lineageId: string | undefined): Promise<CustomPanelDef | null> {
    if (!lineageId) return null
    const legacy = catalog.value.filter(p => !p.sourceWidgetId)
    let removedMatch: CustomPanelDef | null = null
    for (const def of legacy) {
      let fork: Awaited<ReturnType<typeof getWidgetRecord>> | null = null
      try { fork = await getWidgetRecord(def.widgetId) }
      catch { continue }
      if (fork?.lineage?.id !== lineageId) continue
      if (!def.removed) return def
      removedMatch ??= def
    }
    return removedMatch
  }

  /** Remove the strip reference while retaining the fork's state and history. */
  async function removePanel(id: string): Promise<void> {
    const def = defFor(id)
    if (!def) return
    setOpen(id, false)
    const removed = { ...def, removed: true, updatedAt: Date.now() }
    putStoredCustomPanel(removed)
    catalog.value = catalog.value.map(p => p.id === id ? removed : p)
  }
  function hideSuggestion(sourceId: string) {
    if (!hiddenSources.value.includes(sourceId)) hiddenSources.value = [...hiddenSources.value, sourceId]
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hiddenSources.value)) } catch {}
  }
  function showSuggestion(sourceId: string) {
    hiddenSources.value = hiddenSources.value.filter(id => id !== sourceId)
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hiddenSources.value)) } catch {}
  }
  function suggestionHidden(sourceId: string) { return hiddenSources.value.includes(sourceId) }
  function restorePanel(id: string): boolean {
    const def = defFor(id)
    if (!def) return false
    if (def.removed && atLimit.value) { promptUpgrade(); return false }
    const restored = { ...def, removed: false, updatedAt: Date.now() }
    putStoredCustomPanel(restored)
    catalog.value = catalog.value.map(p => p.id === id ? restored : p)
    showSuggestion(def.sourceWidgetId ?? def.widgetId)
    setOpen(id, true)
    return true
  }

  function renamePanel(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    const def = defFor(id)
    if (!def || def.title === next) return
    const updated: CustomPanelDef = { ...def, title: next, updatedAt: Date.now() }
    putStoredCustomPanel(updated)
    catalog.value = catalog.value.map(p => (p.id === id ? updated : p))
  }

  /** True while ANY custom panel is open — the shortcut layer's overlay check. */
  const anyOpen = computed(() => panels.value.some(p => !!openMap.value[p.id]))

  return {
    panels, removedPanels, hiddenSources, panelDefs, openMap, anyOpen,
    restorePanel, hideSuggestion, showSuggestion, suggestionHidden,
    isCustomPanelId, defFor, isOpen, setOpen, openRefFor,
    limit, atLimit, promptUpgrade,
    createFromWidget, removePanel, renamePanel, reload
  }
}
