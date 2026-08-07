// The square-card widget picker: reaching another widget beyond the current screen
// is the whole point of the redesign, so the screen-first grouping order is the
// thing most worth guarding here, alongside search and the pick emit.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksWidgetPicker from '~/components/links/LinksWidgetPicker.vue'

const ENTRIES = [
  { id: 'w2', title: 'Ticker', scope: 'screen', dashboardId: 'd1', workspaceId: 'ws1' },
  { id: 'w3', title: 'News', scope: 'workspace', dashboardId: 'd2', workspaceId: 'ws1' },
  { id: 'w4', title: 'Chart', scope: 'other', dashboardId: 'd3', workspaceId: 'ws2' }
]
const entriesRef = ref([...ENTRIES])
vi.mock('~/composables/links/useLinkableWidgets', () => ({
  useLinkableWidgets: () => ({ entries: entriesRef })
}))
vi.mock('~/composables/widgets/useWidgetThumbnails', () => ({
  useWidgetThumbnails: () => ({ thumbnailFor: () => undefined, loadThumbnails: vi.fn(async () => {}) })
}))

function mount() {
  return mountSuspended(LinksWidgetPicker, { props: { widgetId: 'w1' } })
}

beforeEach(() => {
  entriesRef.value = [...ENTRIES]
})

describe('LinksWidgetPicker', () => {
  it('groups candidates screen-first, then workspace, then other workspaces', async () => {
    const wrapper = await mount()
    const text = wrapper.text()

    expect(text.indexOf('This screen')).toBeLessThan(text.indexOf('This workspace'))
    expect(text.indexOf('This workspace')).toBeLessThan(text.indexOf('Other workspaces'))
    expect(text).toContain('Ticker')
    expect(text).toContain('News')
    expect(text).toContain('Chart')
  })

  it('filters candidates by search text', async () => {
    const wrapper = await mount()
    await wrapper.find('input').setValue('tick')

    expect(wrapper.text()).toContain('Ticker')
    expect(wrapper.text()).not.toContain('News')
    expect(wrapper.text()).not.toContain('Chart')
  })

  it('emits pick with the widget id when a card is clicked', async () => {
    const wrapper = await mount()
    const card = wrapper.findAll('button.picker-tile').find((b) => b.text().includes('Ticker'))!

    await card.trigger('click')

    expect(wrapper.emitted('pick')).toEqual([['w2']])
  })

  it('shows an explanatory empty state with nothing to link to', async () => {
    entriesRef.value = []
    const wrapper = await mount()

    expect(wrapper.text()).toContain('No other widgets yet')
    expect(wrapper.find('button.picker-tile').exists()).toBe(false)
  })
})
