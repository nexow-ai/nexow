import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksTab from '~/components/links/LinksTab.vue'

// Drive the Links store from the test so no IndexedDB / AI runs. The list/editor
// split shares this one reactive store, so creating or opening a link flips the
// parent into the editor view.
const linksArr = ref<any[]>([])
const create = vi.fn(async (input: any) => {
  const l = { id: 'L-new', title: 'New link', bidirectional: false, enabled: true, versions: [], activeVersionId: null, ...input }
  linksArr.value.push(l)
  return l
})
const linksApi = {
  links: linksArr,
  load: vi.fn(async () => {}),
  create,
  remove: vi.fn(async () => {}),
  toggle: vi.fn(),
  rename: vi.fn(async () => {}),
  setBidirectional: vi.fn(),
  generate: vi.fn(async () => true),
  generateTitle: vi.fn(async () => 'Title'),
  restore: vi.fn(async () => {}),
  saveCode: vi.fn(async () => true),
  updateCurrent: vi.fn(async () => true),
  generating: ref(false),
  streamedCode: ref(''),
  error: ref<string | null>(null)
}
vi.mock('~/composables/links/useLinks', () => ({ useLinks: () => linksApi }))
vi.mock('~/composables/links/useLinkLogs', () => ({ useLinkLogs: () => ({ get: () => [], clear: vi.fn(), append: vi.fn() }) }))
vi.mock('~/widgets/db', () => ({ getWidgetRecord: vi.fn(async () => null) }))

// The code editor / version history / log panel have their own suites; stub them
// so the editor view stays light. The prompt <textarea> is the view discriminator.
const stubs = { CodeTab: true, WidgetsVersionHistory: true, WidgetsLogPanel: true, CodeBlock: true }

const self = { id: 'w1', title: 'W1', fx: 0, fy: 0, fw: 1, fh: 1 }
const peer = { id: 'w2', title: 'W2', fx: 0, fy: 0, fw: 1, fh: 1 }

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(LinksTab, {
    props: { widgetId: 'w1', widgetTitle: 'W1', siblings: [self, peer], ...props },
    global: { stubs }
  })
}

beforeEach(() => {
  linksArr.value = []
  vi.clearAllMocks()
})

describe('LinksTab', () => {
  it('starts on the list view with the new-link form', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('New link')
    expect(wrapper.text()).toContain('What are Links?')
    expect(wrapper.text()).toContain('wires events between two widgets')
    // List view has no prompt textarea.
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('opens an existing link in the editor and returns to the list', async () => {
    linksArr.value = [{ id: 'L1', title: 'My link', sourceWidgetId: 'w1', targetWidgetId: 'w2', bidirectional: false, enabled: true, versions: [], activeVersionId: null }]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('My link')

    const row = wrapper.findAll('button').find((b) => b.text().includes('My link'))!
    await row.trigger('click')
    // Editor view: the prompt textarea appears.
    expect(wrapper.find('textarea').exists()).toBe(true)

    await wrapper.find('button[aria-label="Back to links"]').trigger('click')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('discards an empty (never-described) link when leaving the editor', async () => {
    linksArr.value = [{ id: 'L1', title: 'My link', sourceWidgetId: 'w1', targetWidgetId: 'w2', bidirectional: false, enabled: true, versions: [], activeVersionId: null }]
    const wrapper = await mount()
    await wrapper.findAll('button').find((b) => b.text().includes('My link'))!.trigger('click')
    await wrapper.find('button[aria-label="Back to links"]').trigger('click')
    // versions.length === 0 → the placeholder link is removed on leave.
    expect(linksApi.remove).toHaveBeenCalledWith('L1')
  })
})
