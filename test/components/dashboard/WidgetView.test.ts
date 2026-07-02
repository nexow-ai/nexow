import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetView from '~/components/dashboard/WidgetView.vue'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { provideWidgetsActive } from '~/composables/widgets/useWidgetsActive'

// Keep the IndexedDB-backed composables light + deterministic (mirrors the
// WidgetBox suite). useWidgetView / useLinkPick / useWidgetFocus run for real
// against useState, which is fine in the nuxt test env.
const activeCode = ref('')
const loadCode = vi.fn(async () => null)
vi.mock('~/composables/widgets/useWidgetCode', () => ({
  useWidgetCode: vi.fn(() => ({ activeCode, activeVersionId: ref<string | null>(null), loadCode }))
}))
vi.mock('~/composables/widgets/useWidgetLogs', () => ({
  useWidgetLogs: vi.fn(() => ({
    logs: ref<any[]>([]),
    activeVersionId: ref<string | null>(null),
    onLog: vi.fn(),
    clearLogs: vi.fn(async () => {}),
    flushLogs: vi.fn(async () => {}),
    hydrateFor: vi.fn(async () => {})
  }))
}))

const stubs = { DashboardWidgetPromptPanel: true, DashboardWidgetRuntime: true }
const widget = { id: 'wv1', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, title: 'W', locked: false }

beforeEach(() => {
  activeCode.value = ''
  vi.clearAllMocks()
})

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(WidgetView, {
    props: { widget: { ...widget }, ...props },
    global: { stubs }
  })
}

describe('WidgetView', () => {
  it('shows the empty state when there is no code, then switches to the prompt editor on click', async () => {
    const wrapper = await mount({ widget: { ...widget, id: 'empty1' } })
    expect(wrapper.text()).toContain('Describe this widget')
    expect(wrapper.findComponent({ name: 'DashboardWidgetPromptPanel' }).exists()).toBe(false)

    await wrapper.find('button').trigger('click')
    expect(useWidgetView().get('empty1')).toBe('prompt')
    expect(wrapper.findComponent({ name: 'DashboardWidgetPromptPanel' }).exists()).toBe(true)
  })

  it('renders the runtime when active code exists', async () => {
    activeCode.value = 'export function render(){}'
    const wrapper = await mount({ widget: { ...widget, id: 'coded1' } })
    expect(wrapper.findComponent({ name: 'DashboardWidgetRuntime' }).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Describe this widget')
  })

  it('does NOT mount the runtime when its workspace is inactive (virtualized)', async () => {
    activeCode.value = 'export function render(){}'
    // A parent pane that marks the workspace off-screen.
    const Pane = defineComponent({
      props: { widget: { type: Object, required: true } },
      setup(p) {
        provideWidgetsActive(computed(() => false))
        return () => h(WidgetView, { widget: p.widget })
      }
    })
    const wrapper = await mountSuspended(Pane, {
      props: { widget: { ...widget, id: 'inactive1' } },
      global: { stubs }
    })
    // The heavy iframe runtime is replaced by a placeholder; no Describe prompt.
    expect(wrapper.findComponent({ name: 'DashboardWidgetRuntime' }).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Describe this widget')
  })
})
