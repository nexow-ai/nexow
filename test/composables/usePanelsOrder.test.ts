import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

// The header strip's drag-to-reorder state: which order the buttons come back in,
// what a drop does to the list, and how a hidden button rides along. The gesture
// itself (pointer threshold, midpoint rule) lives in HeaderPanels.vue; this covers
// the ordering it drives.

type Panels = ReturnType<typeof usePanels>

/** usePanels touches useState, so it needs a live component scope. */
async function mountPanels(): Promise<Panels> {
  let probe!: Panels
  const Harness = defineComponent({
    setup() {
      probe = usePanels()
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  return probe
}

const DEFAULT_IDS = PANEL_ACTIONS.map(a => a.id)

describe('usePanels order', () => {
  beforeEach(() => {
    // useState singletons survive between tests.
    useState<string[]>('nexow-panels-order').value = []
    useState<Record<string, boolean>>('nexow-panels-hidden').value = {}
  })

  it('defaults to the catalogue order and reports no custom order', async () => {
    const p = await mountPanels()
    expect(p.orderedPanels.value.map(a => a.id)).toEqual(DEFAULT_IDS)
    expect(p.customOrder.value).toBe(false)
  })

  it('drops a button past the one it was dragged onto, rightwards', async () => {
    const p = await mountPanels()
    p.movePanel('library', 'agents')
    expect(p.orderedPanels.value.map(a => a.id).slice(0, 3)).toEqual(['bots', 'agents', 'library'])
    expect(p.customOrder.value).toBe(true)
  })

  it('drops a button before the one it was dragged onto, leftwards', async () => {
    const p = await mountPanels()
    p.movePanel('settings', 'library')
    expect(p.orderedPanels.value.map(a => a.id)[0]).toBe('settings')
    expect(p.orderedPanels.value).toHaveLength(PANEL_ACTIONS.length)
  })

  it('ignores a drop on itself or on an unknown id', async () => {
    const p = await mountPanels()
    p.movePanel('library', 'library')
    p.movePanel('library', 'nope')
    expect(p.customOrder.value).toBe(false)
  })

  it('keeps hidden buttons in the order so showing one puts it back', async () => {
    const p = await mountPanels()
    p.toggle('bots')
    p.movePanel('settings', 'library')
    expect(p.visiblePanels.value.map(a => a.id)).not.toContain('bots')
    p.toggle('bots')
    // Still between library and agents, where it was hidden from.
    const ids = p.orderedPanels.value.map(a => a.id)
    expect(ids.indexOf('bots')).toBe(ids.indexOf('library') + 1)
  })

  it('appends panels that shipped after the saved order, and drops stale ids', async () => {
    const p = await mountPanels()
    // A saved order from an older build: two known ids, one panel since removed.
    useState<string[]>('nexow-panels-order').value = ['settings', 'gone', 'account']
    await nextTick()
    const ids = p.orderedPanels.value.map(a => a.id)
    expect(ids.slice(0, 2)).toEqual(['settings', 'account'])
    expect(ids).toHaveLength(PANEL_ACTIONS.length)
    expect(new Set(ids)).toEqual(new Set(DEFAULT_IDS))
  })

  it('resets back to the catalogue order', async () => {
    const p = await mountPanels()
    p.movePanel('settings', 'library')
    p.resetOrder()
    expect(p.orderedPanels.value.map(a => a.id)).toEqual(DEFAULT_IDS)
    expect(p.customOrder.value).toBe(false)
  })
})
