import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import GroupBox from '~/components/dashboard/GroupBox.vue'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'

// Spy on the store actions; GroupBox calls them directly. useWidgetView stays
// real so we can assert the edit-prompt fan-out actually flips members.
const store = {
  updateGroup: vi.fn(),
  updateWidget: vi.fn(),
  resizeGroup: vi.fn(),
  startResize: vi.fn(),
  endResize: vi.fn(),
  beginGesture: vi.fn(),
  endGesture: vi.fn(),
  setGroupLayout: vi.fn(),
  setGroupActiveTab: vi.fn(),
  toggleGroupLock: vi.fn(),
  toggleGroupHeader: vi.fn(),
  ungroup: vi.fn(),
  removeGroup: vi.fn(),
  removeFromGroup: vi.fn()
}
vi.mock('~/composables/widgets/useDashboards', () => ({ useDashboards: () => store }))
vi.mock('~/composables/widgets/useWidgetDrag', () => ({
  useWidgetDrag: () => ({ interacting: ref(false), cursor: ref(''), start: vi.fn() })
}))

const stubs = { WidgetsView: true, UiContextMenu: true }

function member(id: string, title: string, fx = 0, fy = 0, fw = 1, fh = 1) {
  return { id, title, fx, fy, fw, fh }
}

function makeGroup(layout: 'tabs' | 'mosaic' = 'tabs') {
  return {
    id: 'g1',
    fx: 0.1,
    fy: 0.1,
    fw: 0.5,
    fh: 0.5,
    title: 'My group',
    layout,
    memberIds: ['a', 'b'],
    activeWidgetId: 'a'
  }
}

const members = [member('a', 'Alpha'), member('b', 'Beta')]

beforeEach(() => vi.clearAllMocks())

// canvasW/canvasH/siblings are no longer props (#21); GroupBox reads them from the
// canvas context, which falls back to an empty canvas when unprovided. These tests
// mock useWidgetDrag and don't assert geometry, so the fallback is fine.
async function mount(group = makeGroup()) {
  return mountSuspended(GroupBox, {
    props: { group, members, dashboardId: 'd1' },
    global: { stubs }
  })
}

describe('GroupBox', () => {
  it('tabs layout shows editable member tabs and no group name', async () => {
    const wrapper = await mount(makeGroup('tabs'))
    expect(wrapper.text()).toContain('Alpha')
    expect(wrapper.text()).toContain('Beta')
    expect(wrapper.text()).not.toContain('My group')
  })

  it('rests on the same z-index layer as a free widget', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[data-group-id]').attributes('style') ?? '').toContain('z-index: 10')
  })

  it('mosaic layout shows the single group name', async () => {
    const wrapper = await mount(makeGroup('mosaic'))
    expect(wrapper.text()).toContain('My group')
  })

  it('clicking a member tab switches the active member via the store', async () => {
    const wrapper = await mount(makeGroup('tabs'))
    const beta = wrapper.findAll('div').find((d) => d.text() === 'Beta')!
    await beta.trigger('click')
    expect(store.setGroupActiveTab).toHaveBeenCalledWith('g1', 'b', 'd1')
  })

  it('renders only the active member in tabs layout, all members in mosaic', async () => {
    const tabsWrap = await mount(makeGroup('tabs'))
    expect(tabsWrap.findAllComponents({ name: 'WidgetsView' })).toHaveLength(1)

    const mosaicWrap = await mount(makeGroup('mosaic'))
    expect(mosaicWrap.findAllComponents({ name: 'WidgetsView' })).toHaveLength(2)
  })

  // The single "Edit all prompts" button became the four-button editor tab strip
  // (Chat / Wires / Code / Terminal); Chat is the one that used to be it.
  it('an editor tab fans the view mode — and that tab — out to every member', async () => {
    const wrapper = await mount()
    const view = useWidgetView()
    const tabs = useWidgetEditorTab()
    expect(view.get('a')).toBe('ui')

    await wrapper.find('button[aria-label="Chat"]').trigger('click')
    expect(view.get('a')).toBe('prompt')
    expect(view.get('b')).toBe('prompt')
    expect(tabs.get('a')).toBe('prompt')
    expect(tabs.get('b')).toBe('prompt')

    // A different tab keeps everyone in the editor and moves them together.
    await wrapper.find('button[aria-label="Code"]').trigger('click')
    expect(tabs.get('a')).toBe('code')
    expect(tabs.get('b')).toBe('code')
    expect(view.get('a')).toBe('prompt')

    // Stats rides the same strip: a new id in WIDGET_EDITOR_TABS fans out too.
    await wrapper.find('button[aria-label="Stats"]').trigger('click')
    expect(tabs.get('a')).toBe('stats')
    expect(tabs.get('b')).toBe('stats')
    expect(view.get('a')).toBe('prompt')

    await wrapper.find('button[aria-label="Code"]').trigger('click')

    // Clicking the tab everyone is already on returns them all to the widget.
    await wrapper.find('button[aria-label="Code"]').trigger('click')
    expect(view.get('a')).toBe('ui')
    expect(view.get('b')).toBe('ui')
  })

  it('does not paint the show-widgets header button as selected in the editor', async () => {
    const wrapper = await mount()
    const view = useWidgetView()
    view.set('a', 'prompt')
    view.set('b', 'prompt')
    await nextTick()

    const show = wrapper.findAllComponents({ name: 'UButton' }).find(
      (b) => b.attributes('aria-label') === 'Show all widgets'
    )
    expect(show).toBeTruthy()
    expect(show!.props('color')).toBe('neutral')
    expect(show!.props('variant')).toBe('ghost')
  })

  it('the close button removes the group', async () => {
    const wrapper = await mount()
    const close = wrapper.find('button[aria-label="Remove group"]')
    expect(close.exists()).toBe(true)
    await close.trigger('click')
    expect(store.removeGroup).toHaveBeenCalledWith('g1', 'd1')
  })
})
