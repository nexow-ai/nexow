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
  createWidgetRecord, deleteWidgetRecord, getWidgetRecord, setWidgetChat
} from '~/widgets/db'
import { canCreateCustomPanel, customPanelLimit } from '~/billing/panelTiers'
import {
  CUSTOM_PANEL_ID_PREFIX, isCustomPanelId, listStoredCustomPanels,
  pickCustomPanelIcon, putStoredCustomPanel, removeStoredCustomPanel,
  type CustomPanelDef
} from '~/panels/customPanelStore'
import { backingStore } from '~/utils/persistence/windowScope'
import type { PanelActionDef } from '~/composables/ui-chrome/usePanels'

const OPEN_KEY = 'nexow-custom-panels-open'
let _initialized = false

export type CreateCustomPanelResult = 'created' | 'limit' | 'empty' | 'error'

export function useCustomPanels() {
  const panels = useState<CustomPanelDef[]>('nexow-custom-panels', () => [])
  // Which custom panels are open in THIS window. One map, not one key per panel,
  // so a panel created after boot needs no late key registration anywhere.
  const openMap = useState<Record<string, boolean>>(OPEN_KEY, () => ({}))
  const { tier, promptUpgrade } = usePremiumUi()
  const { copyThumbnailTo } = useWidgetThumbnails()

  if (import.meta.client && !_initialized) {
    _initialized = true
    panels.value = listStoredCustomPanels()
    try {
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
    panels.value = listStoredCustomPanels()
    try {
      const saved = backingStore(OPEN_KEY)?.getItem(OPEN_KEY)
      openMap.value = saved ? JSON.parse(saved) : {}
    }
    catch { openMap.value = {} }
  }

  function defFor(id: string): CustomPanelDef | null {
    return panels.value.find(p => p.id === id) ?? null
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
    if (atLimit.value) return 'limit'
    try {
      const rec = await getWidgetRecord(source.id)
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
        title: source.title.trim() || 'Widget',
        icon: pickCustomPanelIcon(id),
        createdAt: now,
        updatedAt: now
      }
      putStoredCustomPanel(def)
      panels.value = [...panels.value, def]
      setOpen(id, true)
      return 'created'
    }
    catch (err) {
      console.warn('[nexow] turn-into-panel failed', err)
      return 'error'
    }
  }

  /** Delete the panel AND its forked widget record (versions, chat, state — the
   *  db cascade). The canvas original is untouched. */
  async function removePanel(id: string): Promise<void> {
    const def = defFor(id)
    if (!def) return
    setOpen(id, false)
    removeStoredCustomPanel(id)
    panels.value = panels.value.filter(p => p.id !== id)
    // A panel's fork can only have an app if someone installed that fork deliberately.
    try {
      const record = await getWidgetRecord(def.widgetId)
      if (!record?.pwa) await deleteWidgetRecord(def.widgetId)
    }
    catch (err) { console.warn('[nexow] custom-panel fork cleanup failed', err) }
  }

  function renamePanel(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    const def = defFor(id)
    if (!def || def.title === next) return
    const updated: CustomPanelDef = { ...def, title: next, updatedAt: Date.now() }
    putStoredCustomPanel(updated)
    panels.value = panels.value.map(p => (p.id === id ? updated : p))
  }

  /** True while ANY custom panel is open — the shortcut layer's overlay check. */
  const anyOpen = computed(() => panels.value.some(p => !!openMap.value[p.id]))

  return {
    panels, panelDefs, openMap, anyOpen,
    isCustomPanelId, defFor, isOpen, setOpen, openRefFor,
    limit, atLimit, promptUpgrade,
    createFromWidget, removePanel, renamePanel, reload
  }
}
