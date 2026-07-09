import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetBox from '~/components/dashboard/WidgetBox.vue'
import { CANVAS_CONTEXT_KEY } from '~/composables/widgets/useCanvasContext'

// Keep the IndexedDB-backed widget composables light + deterministic. The drag
// composable (useWidgetDrag) and useDashboards run for real — they only touch
// useState / the polyfilled IndexedDB, which is fine in the nuxt test env.
const activeCode = ref('')
const loadCode = vi.fn(async () => null)
vi.mock('~/composables/widgets/useWidgetCode', () => ({
  useWidgetCode: vi.fn(() => ({
    activeCode,
    activeVersionId: ref<string | null>(null),
    loadCode
  }))
}))

const logs = ref<any[]>([])
vi.mock('~/composables/widgets/useWidgetLogs', () => ({
  useWidgetLogs: vi.fn(() => ({
    logs,
    activeVersionId: ref<string | null>(null),
    onLog: vi.fn(),
    clearLogs: vi.fn(async () => {}),
    flushLogs: vi.fn(async () => {}),
    hydrateFor: vi.fn(async () => {})
  }))
}))

// The body panels are exercised in their own suites; stub them so WidgetBox's
// own behaviour (geometry, header, context menu, focus, rename) is isolated.
const stubs = { WidgetsPromptPanel: true, WidgetsRuntime: true }

const widget = { id: 'w1', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, title: 'W', locked: false }

beforeEach(() => {
  activeCode.value = ''
  logs.value = []
  vi.clearAllMocks()
})

// Canvas size + siblings now come from the provided canvas context (#21), not props.
async function mount(opts: { siblings?: unknown[] } = {}) {
  return mountSuspended(WidgetBox, {
    props: { widget: { ...widget } },
    global: {
      stubs,
      provide: {
        [CANVAS_CONTEXT_KEY]: {
          size: ref({ w: 1000, h: 800 }),
          contentSize: ref({ w: 1000, h: 800 }),
          allowXScroll: ref(false),
          allowYScroll: ref(false),
          topLevelItems: ref(opts.siblings ?? []),
          reflow: ref(false),
          reflowRects: ref(new Map())
        }
      }
    }
  })
}

describe('WidgetBox', () => {
  it('renders at the pixel geometry derived from fractions * canvas size', async () => {
    const wrapper = await mount()
    const root = wrapper.find('div.absolute')
    const style = root.attributes('style') ?? ''
    // fx*W=100, fy*H=80, fw*W=300, fh*H=240
    expect(style).toContain('left: 100px')
    expect(style).toContain('top: 80px')
    expect(style).toContain('width: 300px')
    expect(style).toContain('height: 240px')
  })

  it('shows the widget title', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('W')
  })

  it('emits focus on pointerdown', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('pointerdown')
    expect(wrapper.emitted('focus')).toBeTruthy()
  })

  it('renaming the title via the EditableLabel emits update with the new title', async () => {
    const wrapper = await mount()
    // Enter edit mode on the title label, type a new title, commit with Enter.
    await wrapper.find('span').trigger('dblclick')
    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)
    await input.setValue('Renamed')
    await input.trigger('keydown.enter')
    const updates = wrapper.emitted('update') as any[] | undefined
    expect(updates).toBeTruthy()
    expect(updates!.some(([patch]) => patch?.title === 'Renamed')).toBe(true)
  })

  it('right-click opens the context menu (teleported) with action items', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    // The menu is teleported to <body>; assert against the document.
    expect(document.body.textContent).toContain('Maximize')
    expect(document.body.textContent).toContain('Edit widget')
  })

  it('shows the drag-to-link port only with other siblings', async () => {
    const sel = '[aria-label="Drag to link to another widget"]'
    const alone = await mount()
    expect(alone.find(sel).exists()).toBe(false)

    const withPeers = await mount({ siblings: [widget, { ...widget, id: 'w2' }] })
    expect(withPeers.find(sel).exists()).toBe(true)
  })

  it('reads canvas size + siblings from the injected context (no props)', async () => {
    // Belt-and-suspenders for #21: geometry uses the provided context size, and the
    // link port keys off the context's topLevelItems, not any prop.
    const wrapper = await mount({ siblings: [widget, { ...widget, id: 'w2' }] })
    const style = wrapper.find('div.absolute').attributes('style') ?? ''
    expect(style).toContain('width: 300px') // fw 0.3 * ctx width 1000
  })
})
