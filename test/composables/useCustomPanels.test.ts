// "Turn into panel": the fork must carry the widget's WHOLE history (versions,
// active pointer, meta, lineage, chat) under a fresh widget id, the plan cap
// must refuse creation — and only creation — at the limit, and deleting a panel
// must delete its fork but never the source.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { setPremiumTier } from '~/billing/entitlements'
import { CUSTOM_PANEL_KEY_PREFIX, putStoredCustomPanel, type CustomPanelDef } from '~/panels/customPanelStore'

const db = vi.hoisted(() => ({
  getWidgetRecord: vi.fn<(id: string) => Promise<unknown>>(),
  createWidgetRecord: vi.fn(async () => {}),
  setWidgetChat: vi.fn(async () => {}),
  deleteWidgetRecord: vi.fn(async () => {})
}))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...db
}))

type Panels = ReturnType<typeof useCustomPanels>

/** useCustomPanels touches useState, so it needs a live component scope. */
async function mountPanels(): Promise<Panels> {
  let probe!: Panels
  const Harness = defineComponent({
    setup() {
      probe = useCustomPanels()
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  return probe
}

const RECORD = {
  widgetId: 'src-1',
  versions: [{ id: 'v1', code: 'export function render(){}', createdAt: 1 }],
  activeVersionId: 'v1',
  meta: { description: 'a widget' },
  lineage: { id: 'lin-1', createdAt: 1 },
  chat: [{ id: 'm1', role: 'user', text: 'make it' }]
}

function clearStoredPanels() {
  const stale: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k?.startsWith(CUSTOM_PANEL_KEY_PREFIX)) stale.push(k)
  }
  for (const k of stale) localStorage.removeItem(k)
}

describe('useCustomPanels', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.getWidgetRecord.mockResolvedValue(RECORD)
    setPremiumTier('free')
    clearStoredPanels()
    // useState singletons survive between tests.
    useState<CustomPanelDef[]>('nexow-custom-panels').value = []
    useState<Record<string, boolean>>('nexow-custom-panels-open').value = {}
    useState<string[]>('nexow-custom-panel-suggestions-hidden').value = []
  })

  it('forks the whole history under a fresh widget id and opens the panel', async () => {
    const p = await mountPanels()
    const res = await p.createFromWidget({ id: 'src-1', title: 'BTC ticker' })
    expect(res).toBe('created')

    expect(db.createWidgetRecord).toHaveBeenCalledTimes(1)
    const [newWidgetId, versions, activeVersionId, meta, lineage] = db.createWidgetRecord.mock.calls[0]! as unknown[]
    expect(newWidgetId).not.toBe('src-1')
    expect(versions).toBe(RECORD.versions)
    expect(activeVersionId).toBe('v1')
    expect(meta).toBe(RECORD.meta)
    expect(lineage).toBe(RECORD.lineage)

    // The conversation travels to the SAME new id the record was minted under.
    expect(db.setWidgetChat).toHaveBeenCalledWith(newWidgetId, RECORD.chat)

    expect(p.panels.value).toHaveLength(1)
    const def = p.panels.value[0]!
    expect(def.title).toBe('BTC ticker')
    expect(def.widgetId).toBe(newWidgetId)
    expect(p.isOpen(def.id)).toBe(true)
  })

  it('refuses the SECOND panel on free (cap 1) and offers nothing destructive', async () => {
    const p = await mountPanels()
    expect(await p.createFromWidget({ id: 'src-1', title: 'One' })).toBe('created')
    expect(await p.createFromWidget({ id: 'src-2', title: 'Two' })).toBe('limit')
    expect(p.panels.value).toHaveLength(1)
    expect(db.createWidgetRecord).toHaveBeenCalledTimes(1)
    expect(p.atLimit.value).toBe(true)
  })

  it('lifts the cap with the tier — Lite keeps 4', async () => {
    const p = await mountPanels()
    expect(await p.createFromWidget({ id: 'src-1', title: 'One' })).toBe('created')
    setPremiumTier('supporter')
    expect(p.limit.value).toBe(4)
    expect(await p.createFromWidget({ id: 'src-2', title: 'Two' })).toBe('created')
    expect(p.panels.value).toHaveLength(2)
  })

  it('refuses a widget with nothing built yet', async () => {
    db.getWidgetRecord.mockResolvedValue({ widgetId: 'src-1', versions: [], activeVersionId: null })
    const p = await mountPanels()
    expect(await p.createFromWidget({ id: 'src-1', title: 'Empty' })).toBe('empty')
    expect(p.panels.value).toHaveLength(0)
    expect(db.createWidgetRecord).not.toHaveBeenCalled()
  })

  it('reports an error instead of registering a half-made panel', async () => {
    db.createWidgetRecord.mockRejectedValueOnce(new Error('boom'))
    const p = await mountPanels()
    expect(await p.createFromWidget({ id: 'src-1', title: 'Nope' })).toBe('error')
    expect(p.panels.value).toHaveLength(0)
  })

  it('removing and readding preserves the same fork and never deletes widget data', async () => {
    const p = await mountPanels()
    await p.createFromWidget({ id: 'src-1', title: 'One' })
    const def = p.panels.value[0]!
    await p.removePanel(def.id)
    expect(p.panels.value).toHaveLength(0)
    expect(p.isOpen(def.id)).toBe(false)
    expect(db.deleteWidgetRecord).not.toHaveBeenCalled()
    expect(await p.createFromWidget({ id: 'src-1', title: 'One again' })).toBe('created')
    expect(p.panels.value[0]!.id).toBe(def.id)
    expect(p.panels.value[0]!.widgetId).toBe(def.widgetId)
    expect(db.createWidgetRecord).toHaveBeenCalledTimes(1)
  })

  it('deduplicates double promotion and persists manual suggestion hiding', async () => {
    const p = await mountPanels()
    await Promise.all([p.createFromWidget({ id: 'src-1', title: 'One' }), p.createFromWidget({ id: 'src-1', title: 'One' })])
    expect(p.panels.value).toHaveLength(1)
    expect(db.createWidgetRecord).toHaveBeenCalledTimes(1)
    await p.removePanel(p.panels.value[0]!.id)
    p.hideSuggestion('src-1')
    p.reload()
    expect(p.suggestionHidden('src-1')).toBe(true)
    expect(p.removedPanels.value).toHaveLength(1)
    p.showSuggestion('src-1')
    expect(p.restorePanel(p.removedPanels.value[0]!.id)).toBe(true)
    expect(p.panels.value).toHaveLength(1)
    expect(p.suggestionHidden('src-1')).toBe(false)
  })

  // Panels created before `sourceWidgetId` existed know only their fork. Promoting
  // the same canvas widget again used to miss them and fork a second panel with the
  // same title (two "UTMB Race Finder" rows on the strip). The fork's lineage id is
  // the link that is left.
  describe('a legacy panel (no sourceWidgetId)', () => {
    const LEGACY: CustomPanelDef = {
      id: 'custom:legacy-1', widgetId: 'fork-legacy', title: 'Race finder',
      icon: 'i-lucide-gauge', createdAt: 1, updatedAt: 1
    }
    const records: Record<string, unknown> = {
      'src-1': RECORD,
      'fork-legacy': { ...RECORD, widgetId: 'fork-legacy' },
      'src-other': { ...RECORD, widgetId: 'src-other', lineage: { id: 'lin-2', createdAt: 2 } }
    }

    beforeEach(() => {
      setPremiumTier('supporter')
      db.getWidgetRecord.mockImplementation(async (id: string) => records[id] ?? null)
    })

    it('is reopened instead of forking the same widget a second time', async () => {
      putStoredCustomPanel(LEGACY)
      const p = await mountPanels()
      p.reload()

      expect(await p.createFromWidget({ id: 'src-1', title: 'Race finder' })).toBe('created')

      expect(db.createWidgetRecord).not.toHaveBeenCalled()
      expect(p.panels.value.map(d => d.id)).toEqual([LEGACY.id])
      expect(p.isOpen(LEGACY.id)).toBe(true)
      // Stamped, so the next promotion finds it without reading any widget.
      expect(p.panels.value[0]!.sourceWidgetId).toBe('src-1')
      expect(JSON.parse(localStorage.getItem(`${CUSTOM_PANEL_KEY_PREFIX}legacy-1`)!).sourceWidgetId).toBe('src-1')
    })

    it('is brought back when it had been removed', async () => {
      putStoredCustomPanel({ ...LEGACY, removed: true })
      const p = await mountPanels()
      p.reload()

      expect(await p.createFromWidget({ id: 'src-1', title: 'Race finder' })).toBe('created')
      expect(db.createWidgetRecord).not.toHaveBeenCalled()
      expect(p.panels.value.map(d => d.id)).toEqual([LEGACY.id])
      expect(p.removedPanels.value).toHaveLength(0)
    })

    it('does not swallow a different widget', async () => {
      putStoredCustomPanel(LEGACY)
      const p = await mountPanels()
      p.reload()

      expect(await p.createFromWidget({ id: 'src-other', title: 'Other' })).toBe('created')
      expect(db.createWidgetRecord).toHaveBeenCalledTimes(1)
      expect(p.panels.value).toHaveLength(2)
    })
  })

  it('renames in place and persists the new title', async () => {
    const p = await mountPanels()
    await p.createFromWidget({ id: 'src-1', title: 'Old name' })
    const id = p.panels.value[0]!.id
    p.renamePanel(id, '  New name  ')
    expect(p.panels.value[0]!.title).toBe('New name')
    p.renamePanel(id, '   ')
    expect(p.panels.value[0]!.title).toBe('New name')
    p.reload()
    expect(p.panels.value[0]!.title).toBe('New name')
  })

  it('reload picks up records another device replicated in', async () => {
    const p = await mountPanels()
    putStoredCustomPanel({
      id: 'custom:22222222-2222-2222-2222-222222222222',
      widgetId: 'w-remote',
      title: 'From my phone',
      icon: 'i-lucide-gauge',
      createdAt: 5,
      updatedAt: 5
    })
    p.reload()
    expect(p.panels.value.map(d => d.title)).toEqual(['From my phone'])
  })

  it('exposes strip defs with the literal title as the label', async () => {
    const p = await mountPanels()
    await p.createFromWidget({ id: 'src-1', title: 'BTC ticker' })
    const def = p.panelDefs.value[0]!
    expect(def.label).toBe('BTC ticker')
    expect(def.labelKey).toBe('customPanel')
    expect(def.id.startsWith('custom:')).toBe(true)
  })
})
