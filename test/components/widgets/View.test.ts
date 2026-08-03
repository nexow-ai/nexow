import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetView from '~/components/widgets/View.vue'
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

const stubs = { WidgetsPromptPanel: true, WidgetsRuntime: true }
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
  it('shows the empty hero when there is no code, then opens prompt mode on click', async () => {
    const wrapper = await mount({ widget: { ...widget, id: 'empty1' } })
    expect(wrapper.text()).toContain('Build anything you imagine!')
    expect(wrapper.find('widgets-prompt-panel-stub').exists()).toBe(false)

    await wrapper.find('button').trigger('click')
    expect(useWidgetView().get('empty1')).toBe('prompt')
  })

  it('restores the empty hero after clicking outside when there is no code', async () => {
    const wrapper = await mount({ widget: { ...widget, id: 'empty2' } })
    await wrapper.find('button').trigger('click')
    expect(useWidgetView().get('empty2')).toBe('prompt')

    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()

    expect(useWidgetView().get('empty2')).toBe('ui')
    expect(wrapper.text()).toContain('Build anything you imagine!')
  })

  // The composer's own overlays — the "+" attach/connections menu, a dropdown, a
  // dialog — are PORTALLED to <body>, so a pointerdown in one of them is genuinely
  // outside the widget body. Folding the builder away on that click made the
  // connections picker unreachable on a widget with nothing in it yet, which is
  // precisely the widget you open it to set up.
  it('keeps the builder open when the click lands in one of its portalled menus', async () => {
    const wrapper = await mount({ widget: { ...widget, id: 'empty3' } })
    await wrapper.find('button').trigger('click')
    expect(useWidgetView().get('empty3')).toBe('prompt')

    const portal = document.createElement('div')
    portal.setAttribute('data-reka-popper-content-wrapper', '')
    const row = document.createElement('button')
    portal.appendChild(row)
    document.body.appendChild(portal)
    row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()

    expect(useWidgetView().get('empty3')).toBe('prompt')
    portal.remove()
  })

  it('renders the runtime when active code exists', async () => {
    activeCode.value = 'export function render(){}'
    const wrapper = await mount({ widget: { ...widget, id: 'coded1' } })
    expect(wrapper.findComponent({ name: 'WidgetsRuntime' }).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Build anything you imagine!')
  })

  it('does NOT mount the runtime when its workspace is inactive (virtualized)', async () => {
    activeCode.value = 'export function render(){}'
    // A parent pane that marks the workspace off-screen.
    const Pane = defineComponent({
      props: { widget: { type: Object, required: true } },
      setup(p) {
        provideWidgetsActive(computed(() => false))
        // `type: Object` gives `p.widget` the shapeless `Record<string, any>`, which
        // does not satisfy WidgetView's own prop type.
        return () => h(WidgetView, { widget: p.widget as never })
      }
    })
    const wrapper = await mountSuspended(Pane, {
      props: { widget: { ...widget, id: 'inactive1' } },
      global: { stubs }
    })
    // The heavy iframe runtime is replaced by a placeholder; no empty hero.
    expect(wrapper.findComponent({ name: 'WidgetsRuntime' }).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Build anything you imagine!')
  })

  it('emits requestMaximize on dblclick in Builder (prompt) mode', async () => {
    useWidgetView().set('prompt-dbl', 'prompt')
    const wrapper = await mount({ widget: { ...widget, id: 'prompt-dbl' } })
    const panel = wrapper.find('widgets-prompt-panel-stub')
    expect(panel.exists()).toBe(true)

    await panel.trigger('dblclick')
    expect(wrapper.emitted('requestMaximize')).toBeTruthy()
  })

  it('does not maximize when dblclick lands on an interactive builder control', async () => {
    // Mount a real panel root so closest() can see a button target — the stub
    // alone has no inner interactive nodes.
    const stubsWithPanel = {
      ...stubs,
      WidgetsPromptPanel: {
        template: `<div class="panel"><button type="button">tab</button><div class="pad">pad</div></div>`
      }
    }
    useWidgetView().set('prompt-dbl-btn', 'prompt')
    const wrapper = await mountSuspended(WidgetView, {
      props: { widget: { ...widget, id: 'prompt-dbl-btn' } },
      global: { stubs: stubsWithPanel }
    })

    await wrapper.find('button').trigger('dblclick')
    expect(wrapper.emitted('requestMaximize')).toBeFalsy()

    await wrapper.find('.pad').trigger('dblclick')
    expect(wrapper.emitted('requestMaximize')).toBeTruthy()
  })
})
