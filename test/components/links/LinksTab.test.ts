import { describe, it, expect, vi, beforeEach } from 'vitest'
import { __resetPersistedStateBindingsForTests, reloadPersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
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
// A two-widget (w1 = self, w2 = peer) linkable-set standing in for the old
// `siblings` prop, so LinksTab's prefill/openForTarget logic and
// LinksTabList/LinksTabEditor's endpoint-title lookups all resolve the same way.
vi.mock('~/composables/links/useLinkableWidgets', () => ({
  useLinkableWidgets: () => ({
    titleFor: (id: string) => ({ w1: 'W1', w2: 'W2' } as Record<string, string>)[id],
    byId: ref(new Map([['w1', { id: 'w1', title: 'W1' }], ['w2', { id: 'w2', title: 'W2' }]]))
  })
}))
vi.mock('~/composables/links/useWidgetAttachments', () => ({
  useWidgetAttachments: () => ({
    attachments: ref([]),
    load: vi.fn(async () => {}),
    refreshLabel: vi.fn(async () => {}),
    remove: vi.fn(),
    setEnabled: vi.fn()
  })
}))
// The hub's inventory reaches into connections/bots/agents (Supabase, IndexedDB) —
// none of which this file is about. One peer widget is enough for the routing tests.
vi.mock('~/composables/widgets/useWidgetThumbnails', () => ({
  useWidgetThumbnails: () => ({
    thumbnailFor: () => undefined,
    pictureFor: () => undefined,
    loadThumbnails: vi.fn(async () => {})
  })
}))
vi.mock('~/composables/links/useLinkInventory', () => ({
  useLinkInventory: () => ({
    widgets: ref([{ id: 'w2', title: 'W2', scope: 'screen', dashboardId: 'd1', workspaceId: 'ws1' }]),
    sources: ref([]),
    load: vi.fn(async () => {}),
    titleFor: (id: string) => ({ w1: 'W1', w2: 'W2' } as Record<string, string>)[id],
    sourceFor: () => undefined
  })
}))

// The code editor / version history / log panel have their own suites; stub them
// so the editor view stays light. The prompt <textarea> is the view discriminator.
// The new hub's picker/art children have their own suites too — stub them here so
// this file stays about LinksTab's list<->edit routing, not picker internals.
const stubs = {
  CodeTab: true,
  WidgetsVersionHistory: true,
  WidgetsLogPanel: true,
  CodeBlock: true,
  LinksRadialArt: true,
  LinksNlComposer: true,
  LinksWidgetPicker: true,
  LinksSourcePicker: true,
  LinksRebuildBar: true
}

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(LinksTab, {
    props: { widgetId: 'w1', widgetTitle: 'W1', ...props },
    global: { stubs }
  })
}

beforeEach(() => {
  __resetPersistedStateBindingsForTests()
  try { localStorage.removeItem('nexow-wires-intro') } catch {}
  reloadPersistedBooleanState('nexow-wires-intro', false)
  linksArr.value = []
  vi.clearAllMocks()
})

describe('LinksTab', () => {
  it('starts on the list view with the picker hub', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Widgets')
    expect(wrapper.text()).toContain('Connections')
    expect(wrapper.find('button[aria-label="What are wires?"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('carries events between two widgets')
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

    await wrapper.find('button[aria-label="Back to wires"]').trigger('click')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('discards an empty (never-described) link when leaving the editor', async () => {
    linksArr.value = [{ id: 'L1', title: 'My link', sourceWidgetId: 'w1', targetWidgetId: 'w2', bidirectional: false, enabled: true, versions: [], activeVersionId: null }]
    const wrapper = await mount()
    await wrapper.findAll('button').find((b) => b.text().includes('My link'))!.trigger('click')
    await wrapper.find('button[aria-label="Back to wires"]').trigger('click')
    // versions.length === 0 → the placeholder link is removed on leave.
    expect(linksApi.remove).toHaveBeenCalledWith('L1')
  })

  // Generating used to hand control to the host, which flipped the widget back to its
  // running view — so the instant the wiring existed you were thrown out of the tab that
  // manages it, having never seen it join the list. The link runs off the canvas either
  // way, so landing on the list costs nothing and leaves the new row one click away.
  describe('after generating', () => {
    const withCode = {
      id: 'L1', title: 'My link', sourceWidgetId: 'w1', targetWidgetId: 'w2',
      bidirectional: false, enabled: true,
      versions: [{ id: 'v1', prompt: 'p', code: 'export function connect(){}', createdAt: 1 }],
      activeVersionId: 'v1'
    }

    async function generateFrom(wrapper: Awaited<ReturnType<typeof mount>>) {
      wrapper.findComponent({ name: 'LinksTabEditor' }).vm.$emit('generated')
      await flushPromises()
    }

    it('returns to the list instead of leaving the tab', async () => {
      linksArr.value = [withCode]
      const wrapper = await mount()
      await wrapper.findAll('button').find((b) => b.text().includes('My link'))!.trigger('click')
      expect(wrapper.find('textarea').exists()).toBe(true)

      await generateFrom(wrapper)

      expect(wrapper.find('textarea').exists()).toBe(false)
      expect(wrapper.text()).toContain('My link')
    })

    it('marks the link it just made', async () => {
      linksArr.value = [withCode]
      const wrapper = await mount()
      await wrapper.findAll('button').find((b) => b.text().includes('My link'))!.trigger('click')
      await generateFrom(wrapper)

      expect(wrapper.findComponent({ name: 'LinksTabList' }).props('highlightId')).toBe('L1')
    })

    it('keeps a link that now has code', async () => {
      linksArr.value = [withCode]
      const wrapper = await mount()
      await wrapper.findAll('button').find((b) => b.text().includes('My link'))!.trigger('click')
      await generateFrom(wrapper)

      expect(linksApi.remove).not.toHaveBeenCalled()
    })
  })
})
