// The Backend tab is for every code widget now, and it decides between two bodies from the
// ACTIVE tree:
//
//   * an APP widget gets its deployment (AppBackendTab), and a Public API section below it
//     ONLY while its record still carries a declarative spec;
//   * any other widget runs in the browser: a card that says so (with the way to ask Chat
//     for a backend) and its Public API.
//
// Until the version is read the tree is a placeholder that is never an app, so the
// browser-only card would be wrong for an app widget's first frames — a skeleton holds.
// Children are stubbed to their contract; each has its own suite.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BackendTab from '~/components/widgets/BackendTab.vue'

const { state } = vi.hoisted(() => ({
  state: {
    draft: '',
    setDraft: vi.fn(),
    setTab: vi.fn()
  }
}))

vi.mock('~/composables/widgets/useWidgetDraft', async () => {
  const { ref } = await import('vue')
  return {
    useWidgetDraft: () => {
      const draft = ref(state.draft)
      return { draft, set: state.setDraft, hydrate: vi.fn(), clear: vi.fn() }
    }
  }
})

vi.mock('~/composables/widgets/useWidgetEditorTab', () => ({
  useWidgetEditorTab: () => ({ set: state.setTab, get: () => 'backend', open: vi.fn(), clear: vi.fn(), tabs: { value: {} } })
}))

const stubs = {
  WidgetsAppBackendTab: {
    props: ['widgetId', 'files', 'lineageId', 'activeVersionId'],
    template: '<div class="app-backend-stub" :data-lineage="lineageId" :data-active="activeVersionId"><slot /></div>'
  },
  // Reads the widget's auto-trade consent from its record; its own test is autoTradeRecord.
  WidgetsAutoTradeCard: { props: ['widgetId'], template: '<div class="auto-trade-stub" />' },
  WidgetsPublicApiSection: {
    // `legacy` typed Boolean like the real prop, so the bare attribute reads as true.
    props: { widgetId: String, widgetTitle: String, legacy: Boolean },
    template: '<div class="public-api-stub" :data-widget="widgetId" :data-title="widgetTitle" :data-legacy="String(!!legacy)" />'
  }
}

const PLAIN = [{ path: 'index.js', code: 'export function render(){}' }]
const APP = [
  { path: 'index.js', code: 'export function render(){}' },
  { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'desk', name: 'Desk' }) },
  { path: 'backend/index.js', code: 'export default {}' }
]

async function mount(props: Record<string, unknown>) {
  return mountSuspended(BackendTab, {
    props: { widgetId: 'w1', widgetTitle: 'Quotes', files: PLAIN, ...props },
    global: { stubs }
  })
}

describe('BackendTab', () => {
  beforeEach(() => {
    state.draft = ''
    state.setDraft.mockReset()
    state.setTab.mockReset()
  })

  it('a browser-only widget: says where it runs, and shows its Public API', async () => {
    const wrapper = await mount({})
    expect(wrapper.find('.app-backend-stub').exists()).toBe(false)
    expect(wrapper.get('.backend-browser-only').text()).toMatch(/runs in the browser/i)
    const api = wrapper.get('.public-api-stub')
    expect(api.attributes('data-widget')).toBe('w1')
    expect(api.attributes('data-title')).toBe('Quotes')
    expect(api.attributes('data-legacy')).toBe('false')
  })

  it('Add a backend opens Chat with a sentence to finish', async () => {
    const wrapper = await mount({})
    await wrapper.findAll('button').find((b) => b.text().includes('Add a backend'))!.trigger('click')
    expect(state.setDraft).toHaveBeenCalledWith('Add a backend to this widget so it can ')
    expect(state.setTab).toHaveBeenCalledWith('w1', 'prompt')
  })

  it('never writes over a draft the user already typed', async () => {
    state.draft = 'make it blue'
    const wrapper = await mount({})
    await wrapper.findAll('button').find((b) => b.text().includes('Add a backend'))!.trigger('click')
    expect(state.setDraft).not.toHaveBeenCalled()
    expect(state.setTab).toHaveBeenCalledWith('w1', 'prompt')
  })

  it('an app widget gets its deployment, and no Public API without a spec', async () => {
    const wrapper = await mount({ files: APP, lineageId: 'lin-1', activeVersionId: 'v9' })
    const app = wrapper.get('.app-backend-stub')
    expect(app.attributes('data-lineage')).toBe('lin-1')
    expect(app.attributes('data-active')).toBe('v9')
    expect(wrapper.find('.public-api-stub').exists()).toBe(false)
    expect(wrapper.find('.backend-browser-only').exists()).toBe(false)
  })

  it('an app widget whose record still carries a spec keeps it, marked as legacy, under the deployment', async () => {
    const wrapper = await mount({ files: APP, hasApiSpec: true })
    const api = wrapper.get('.app-backend-stub .public-api-stub')
    expect(api.attributes('data-legacy')).toBe('true')
  })

  it('holds a skeleton until the active version is read', async () => {
    const wrapper = await mount({ loading: true })
    expect(wrapper.findAll('.backend-skeleton').length).toBeGreaterThan(0)
    expect(wrapper.find('.backend-browser-only').exists()).toBe(false)
    expect(wrapper.find('.public-api-stub').exists()).toBe(false)
    expect(wrapper.find('.app-backend-stub').exists()).toBe(false)
  })
})
