// The square-card widget picker: reaching another widget beyond the current screen
// is the whole point of the redesign, so the screen-first grouping order is the
// thing most worth guarding here, alongside the pick emit. Search now lives in the
// parent (one query covers widgets, connections, bots and agents), so entries
// arrive already filtered.
import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksWidgetPicker from '~/components/links/LinksWidgetPicker.vue'
import type { LinkableWidgetEntry } from '~/composables/links/useLinkableWidgets'

const ENTRIES: LinkableWidgetEntry[] = [
  { id: 'w2', title: 'Ticker', scope: 'screen', dashboardId: 'd1', workspaceId: 'ws1' },
  { id: 'w3', title: 'News', scope: 'workspace', dashboardId: 'd2', workspaceId: 'ws1' },
  { id: 'w4', title: 'Chart', scope: 'other', dashboardId: 'd3', workspaceId: 'ws2' }
]

vi.mock('~/composables/widgets/useWidgetThumbnails', () => ({
  useWidgetThumbnails: () => ({ thumbnailFor: () => undefined, pictureFor: () => undefined, loadThumbnails: vi.fn(async () => {}) })
}))

function mount(entries: LinkableWidgetEntry[] = ENTRIES) {
  return mountSuspended(LinksWidgetPicker, { props: { entries } })
}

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

  it('renders only the scopes it was given entries for', async () => {
    const wrapper = await mount([ENTRIES[0]!])
    const text = wrapper.text()

    expect(text).toContain('This screen')
    expect(text).not.toContain('This workspace')
    expect(text).not.toContain('Other workspaces')
  })

  it('emits pick with the widget id when a card is clicked', async () => {
    const wrapper = await mount()
    const card = wrapper.findAll('button.picker-tile').find((b) => b.text().includes('Ticker'))!

    await card.trigger('click')

    expect(wrapper.emitted('pick')).toEqual([['w2']])
  })

  it('renders nothing at all with no entries', async () => {
    const wrapper = await mount([])

    expect(wrapper.find('button.picker-tile').exists()).toBe(false)
  })
})
