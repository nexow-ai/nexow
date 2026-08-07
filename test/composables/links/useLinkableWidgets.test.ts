// The Links tab's widget picker enumerates screen-first: this widget is excluded,
// its screen's widgets come first, then the rest of the workspace, then everywhere
// else — and a widget already surfaced at an earlier tier is never repeated.
import { describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { useLinkableWidgets } from '~/composables/links/useLinkableWidgets'

function widget(id: string, title: string, groupId?: string) {
  return { id, title, fx: 0, fy: 0, fw: 1, fh: 1, ...(groupId ? { groupId } : {}) }
}

const d1 = { id: 'd1', name: 'Screen 1', widgets: [widget('w1', 'Self'), widget('w2', 'Ticker'), widget('wg', 'Grouped', 'g1')] }
const d2 = { id: 'd2', name: 'Screen 2', widgets: [widget('w3', 'News')] }
const ws1 = { id: 'ws1', name: 'Workspace 1', dashboards: [d1, d2], activeDashboardId: 'd1' }

const d3 = { id: 'd3', name: 'Screen 3', widgets: [widget('w4', 'Chart')] }
const ws2 = { id: 'ws2', name: 'Workspace 2', dashboards: [d3], activeDashboardId: 'd3' }

const store = {
  activeDashboard: ref(d1),
  activeWorkspace: ref(ws1),
  workspaces: ref([ws1, ws2])
}
vi.mock('~/composables/widgets/useDashboards', () => ({ useDashboards: () => store }))

describe('useLinkableWidgets', () => {
  it('excludes the widget itself', () => {
    const { entries } = useLinkableWidgets(() => 'w1')
    expect(entries.value.map((e) => e.id)).not.toContain('w1')
  })

  it('orders screen, then workspace, then other workspaces', () => {
    const { entries } = useLinkableWidgets(() => 'w1')
    const byId = new Map(entries.value.map((e) => [e.id, e.scope]))

    expect(byId.get('w2')).toBe('screen')
    expect(byId.get('wg')).toBe('screen') // grouped widgets are real, linkable targets
    expect(byId.get('w3')).toBe('workspace')
    expect(byId.get('w4')).toBe('other')
  })

  it('never repeats a widget already surfaced at an earlier tier', () => {
    const { entries } = useLinkableWidgets(() => 'w1')
    const ids = entries.value.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    // w2 lives in d1, which is also iterated again as part of ws1.dashboards —
    // it must show up exactly once, tagged 'screen', not a second time as 'workspace'.
    expect(ids.filter((id) => id === 'w2')).toHaveLength(1)
  })

  it('titleFor resolves any enumerated widget, byId excludes self', () => {
    const { titleFor, byId } = useLinkableWidgets(() => 'w1')
    expect(titleFor('w3')).toBe('News')
    expect(titleFor('nope')).toBeUndefined()
    expect(byId.value.has('w1')).toBe(false)
    expect(byId.value.has('w4')).toBe(true)
  })

  it('reaches widgets in another workspace entirely', () => {
    const { entries } = useLinkableWidgets(() => 'w1')
    expect(entries.value.some((e) => e.id === 'w4' && e.workspaceId === 'ws2' && e.dashboardId === 'd3')).toBe(true)
  })
})
