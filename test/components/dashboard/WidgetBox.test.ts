import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, nextTick, ref, type Ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import WidgetBox from '~/components/dashboard/WidgetBox.vue'
import { imageWidgetCode } from '~/utils/dashboard/imageWidget'
import WidgetsView from '~/components/widgets/View.vue'
import { CANVAS_CONTEXT_KEY } from '~/composables/widgets/useCanvasContext'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetHeaderItems } from '~/composables/widgets/useWidgetHeaderItems'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'
import type { Widget } from '~/composables/widgets/useDashboards'
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'
import { shareHostState } from '~/composables/marketplace/useShareHost'
import { resetCanvasBoxLayer } from '~/composables/widgets/useCanvasBoxLayer'
import { useWidgetBus, __resetWidgetBus } from '~/composables/links/useWidgetBus'
import { useLinks } from '~/composables/links/useLinks'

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

const saveWidgetToLibrary = vi.fn()
const loadLibrary = vi.fn(async () => {})
vi.mock('~/composables/library/useWidgetLibrary', () => ({
  useWidgetLibrary: vi.fn(() => ({
    library: ref([]),
    loadLibrary,
    saveWidgetToLibrary
  }))
}))

// Both publish doors open on the widget's stored RECORD (a read), and archive to the
// library in the background. Only the read is stubbed: the rest of the module is real.
const getWidgetRecord = vi.fn()
vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  getWidgetRecord: (...args: unknown[]) => getWidgetRecord(...args)
}))

// The Sell door captures a thumbnail while the dialog is open (up to ~7s). Stub it so
// a publish in these tests never waits on a missing runtime.
vi.mock('~/composables/widgets/useWidgetThumbnails', () => ({
  useWidgetThumbnails: vi.fn(() => ({
    captureThumbnailFor: vi.fn(async () => null),
    thumbnailFor: () => undefined,
    iconFor: () => undefined,
    loadThumbnails: vi.fn(async () => {}),
    ensureThumbnailsLoaded: vi.fn(async () => {}),
    setThumbnail: vi.fn(async () => {}),
    removeThumbnail: vi.fn(async () => {}),
    isFresh: () => false,
    thumbnails: ref({})
  }))
}))

const attachWidget = vi.fn()
const openCompose = vi.fn()
const sendWidgetImage = vi.fn()
const sendWidgetData = vi.fn()
vi.mock('~/composables/community/useCommunityCompose', () => ({
  useCommunityCompose: vi.fn(() => ({
    attachWidget,
    open: openCompose,
    sendWidgetImage,
    sendWidgetData
  }))
}))

const authUserId = ref<string | null>('user-1')
const authIsAuthenticated = computed(() => !!authUserId.value)
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({
    userId: authUserId,
    isAuthenticated: authIsAuthenticated
  }))
}))

const openAuth = vi.fn()
vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: vi.fn(() => ({
    openAuth,
    // Read by useAiProviderPrompt's watcher (registered from the auth plugin).
    open: ref(false)
  }))
}))

// The body panels are exercised in their own suites; stub them so WidgetBox's
// own behaviour (geometry, header, context menu, focus, rename) is isolated.
const stubs = { WidgetsPromptPanel: true, WidgetsRuntime: true }

/** Code a builder wrote — as opposed to a starter (photo, website, file…). */
const PROGRAM = 'export async function render(ctx) { ctx.mount.textContent = "hi" }'

// Typed as Widget (not inferred) so optional fields like `tiled` are valid in
// the per-test overrides.
const widget: Widget = { id: 'w1', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, title: 'W', locked: false }
const libraryEntry = {
  id: 'lib-1',
  title: 'W',
  versions: [{ id: 'v1', code: 'export async function render() {}', createdAt: 1 }],
  activeVersionId: 'v1',
  createdAt: 1,
  updatedAt: 1
}

beforeEach(() => {
  activeCode.value = 'export default function App() { return null }'
  logs.value = []
  authUserId.value = 'user-1'
  saveWidgetToLibrary.mockResolvedValue(libraryEntry)
  getWidgetRecord.mockReset()
  getWidgetRecord.mockResolvedValue({ ...libraryEntry, id: 'w1' })
  // The share dialog is app-wide state, so one test's share must not leak into
  // the next. (Read via shareHostState, not useShareHost — the latter calls
  // useI18n and may only run inside a component setup.)
  const share = shareHostState()
  share.open.value = false
  share.request.value = null
  share.postOpen.value = false
  share.postRequest.value = null
  vi.clearAllMocks()
  resetCanvasBoxLayer()
  __resetWidgetBus()
  useLinks().links.value = []
})

// Canvas size + siblings now come from the provided canvas context (#21), not props.
async function mount(opts: {
  siblings?: unknown[]
  widget?: Partial<typeof widget>
  offScreenLinks?: OffScreenLinkEntry[]
  wired?: boolean
  /** Canvas zoom + the part of the canvas on screen (content px), as DashboardCanvas provides them. */
  zoom?: number
  view?: { x: number, y: number, w: number, h: number }
  attachTo?: HTMLElement
  groupDragIds?: Ref<readonly string[]>
} = {}) {
  const wrapper = await mountSuspended(WidgetBox, {
    attachTo: opts.attachTo,
    props: { widget: { ...widget, ...opts.widget }, offScreenLinks: opts.offScreenLinks, wired: opts.wired },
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
          reflowRects: ref(new Map()),
          ...(opts.zoom !== undefined ? { zoom: ref(opts.zoom) } : {}),
          ...(opts.view ? { view: ref(opts.view) } : {}),
          toContentPoint: () => null,
          edgeAutoScroll: () => {},
          ...(opts.groupDragIds ? { groupDragIds: opts.groupDragIds } : {})
        }
      }
    }
  })
  // The header's hover actions mount on first pointer contact (lazy by design); a user reaches
  // the buttons by hovering the bar, so the helper does the same.
  const hdr = wrapper.find('.widget-hdr')
  if (hdr.exists()) { await hdr.trigger('pointerenter'); await nextTick() }
  return wrapper
}

// The menu is teleported to <body>, and a section row (View, Zoom, Share…)
// opens its children in a flyout that renders as a SIBLING of the menu panel —
// so a document-wide button scan reaches both. `.at(-1)` skips any same-text
// control the box itself renders earlier in the document.
function menuRow(label: string) {
  return [...document.body.querySelectorAll('button')].filter((b) => b.textContent?.includes(label)).at(-1)
}

async function openMenuSection(label: string) {
  const row = menuRow(label)
  expect(row).toBeTruthy()
  row!.click()
  await nextTick()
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
    expect(style).toContain('z-index: 10')
  })

  it('raises above groups and joins when the widget goes fullscreen', async () => {
    const wrapper = await mount()
    const fullscreen = wrapper.find('button[aria-label="Full screen widget"]')
    expect(fullscreen.exists()).toBe(true)
    await fullscreen.trigger('click')
    await nextTick()
    expect(wrapper.find('div.absolute').attributes('style') ?? '').toContain('z-index: 86')
  })

  // Canvas zoom scales the content layer, so the screen shows `size / zoom` of the
  // canvas, from the scroll offset. Fullscreen and maximize must fill THAT — filling
  // the 100% rect left a zoomed-out screen three-quarters empty and pushed a
  // zoomed-in widget off the edges.
  function boxStyle(wrapper: Awaited<ReturnType<typeof mount>>) {
    return wrapper.find('div.absolute').attributes('style') ?? ''
  }

  it('fullscreen fills the same app viewport as panels at 50% zoom', async () => {
    const wrapper = await mount({ zoom: 0.5, view: { x: 0, y: 0, w: 2000, h: 1600 } })
    await wrapper.find('button[aria-label="Full screen widget"]').trigger('click')
    await nextTick()
    const style = boxStyle(wrapper)
    expect(style).toContain('left: 0px')
    expect(style).toContain('top: 0px')
    expect(style).toContain('width: auto')
    expect(style).toContain('height: auto')
  })

  it('fullscreen fills the same app viewport when zoomed and scrolled', async () => {
    const wrapper = await mount({ zoom: 2, view: { x: 250, y: 200, w: 500, h: 400 } })
    await wrapper.find('button[aria-label="Full screen widget"]').trigger('click')
    await nextTick()
    const style = boxStyle(wrapper)
    expect(style).toContain('left: 0px')
    expect(style).toContain('top: 0px')
    expect(style).toContain('width: auto')
    expect(style).toContain('height: auto')
  })

  // Full screen can be shrunk by its edges into a centred window. Geometry only:
  // the same root element, restyled — the widget body is never remounted.
  it('full screen shrinks to a remembered, centred size without remounting the body', async () => {
    const sizes = useState<Record<string, { w: number | null, h: number | null }>>('nexow-sheet-sizes')
    sizes.value = {}
    const wrapper = await mount()
    expect(wrapper.find('[data-sheet-grip]').exists()).toBe(false)
    const body = wrapper.get('[data-widget-body="w1"]').element

    await wrapper.find('button[aria-label="Full screen widget"]').trigger('click')
    await nextTick()
    expect(wrapper.findAll('[data-sheet-grip]')).toHaveLength(8)
    expect(boxStyle(wrapper)).toContain('width: auto')
    expect(wrapper.find('.widget-sheet-backdrop').exists()).toBe(false)

    sizes.value = { 'widget:w1': { w: 900, h: 600 } }
    await nextTick()
    const style = boxStyle(wrapper)
    expect(style).toContain('width: 900px')
    expect(style).toContain('height: 600px')
    // Never larger than a window that has shrunk since.
    expect(style).toContain('max-width: 100%')
    expect(style).toContain('margin: auto')
    expect(style).toContain('left: 0px')
    expect(wrapper.find('.widget-sheet-backdrop').exists()).toBe(true)
    expect(wrapper.get('[data-widget-body="w1"]').element === body).toBe(true)

    // Escape still leaves full screen; the size is kept for the next time.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('[data-sheet-grip]').exists()).toBe(false)
    expect(boxStyle(wrapper)).not.toContain('margin: auto')
    expect(sizes.value['widget:w1']).toEqual({ w: 900, h: 600 })
    sizes.value = {}
  })

  it('maximize grows to the corners of the zoomed-out screen', async () => {
    const wrapper = await mount({ zoom: 0.5, view: { x: 0, y: 0, w: 2000, h: 1600 } })
    await wrapper.find('[data-widget-header], .no-callout').trigger('dblclick')
    await nextTick()
    const style = boxStyle(wrapper)
    expect(style).toContain('left: 0px')
    expect(style).toContain('top: 0px')
    expect(style).toContain('width: 2000px')
    expect(style).toContain('height: 1600px')
  })

  it('a maximized box keeps its grips; taking one docks it at the maximized rect and resizes from there', async () => {
    const wrapper = await mount({ zoom: 1, view: { x: 0, y: 0, w: 2000, h: 1600 } })
    await wrapper.find('[data-widget-header], .no-callout').trigger('dblclick')
    await nextTick()
    expect(boxStyle(wrapper)).toContain('width: 2000px')
    const grip = wrapper.find('.grip-corner')
    expect(grip.exists()).toBe(true)
    await grip.trigger('pointerdown', { clientX: 2000, clientY: 1600, button: 0, pointerId: 1 })
    // No longer maximized: docked at exactly the rect it had on screen.
    const docked = (wrapper.emitted('update')!.at(-1) as [Partial<Widget>])[0]
    expect(docked.fx).toBeCloseTo(0)
    expect(docked.fy).toBeCloseTo(0)
    expect(docked.fw! * 1000).toBeCloseTo(2000)
    expect(docked.fh! * 800).toBeCloseTo(1600)
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 2000, clientY: 1600, pointerId: 1 }))
    await nextTick()
    wrapper.unmount()
  })

  it('collapse to title preserves the mounted body and restores its exact height', async () => {
    // happy-dom calculates ancestor display only for a connected tree.
    const wrapper = await mount({ attachTo: document.body })
    // View has a fragment root (including modal siblings), whose comment node
    // VTU reports as visible. Check the actual widget document and its wrapper.
    const body = wrapper.get('[data-widget-body="w1"]').element
    // Neither the header bar nor the right-click menu offers "Collapse to title" any
    // more (removed on purpose; the View section keeps "Collapse to tile"). The
    // toggle-collapse shortcut is what still collapses.
    expect(wrapper.find('button[aria-label="Collapse to title"]').exists()).toBe(false)
    await wrapper.find('div.absolute').trigger('contextmenu')
    await nextTick()
    expect(menuRow('Collapse to title')).toBeFalsy()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    const focus = useWidgetFocus()
    focus.focusedWidgetId.value = 'w1'
    focus.dispatchAction('toggle-collapse')
    focus.focusedWidgetId.value = null
    await nextTick()
    const patch = (wrapper.emitted('update')!.at(-1) as [Partial<Widget>])[0]
    expect(patch).toMatchObject({ collapsed: true, headerHidden: false, collapseRestore: { fh: .3 } })
    await wrapper.setProps({ widget: { ...widget, ...patch } })
    expect(wrapper.get('[data-widget-body="w1"]').element === body).toBe(true)
    expect(wrapper.get('[data-widget-body="w1"]').isVisible()).toBe(false)
    expect(getComputedStyle(body.parentElement!).display).toBe('none')
    expect(body.parentElement!.getAttribute('aria-hidden')).toBe('true')
    expect(body.parentElement!.hasAttribute('inert')).toBe(true)
    await wrapper.find('button[aria-label="Expand widget"]').trigger('click')
    expect((wrapper.emitted('update')!.at(-1) as [Partial<Widget>])[0]).toMatchObject({ collapsed: false, fh: .3 })
    wrapper.unmount()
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

  it('a floating window paints above a resting tile', async () => {
    const wrapper = await mount({ widget: { floating: true, floatZ: 1 } })
    const style = wrapper.find('div.absolute').attributes('style') ?? ''
    expect(style).toContain('z-index: 33')
    expect(wrapper.find('.widget-box--window').exists()).toBe(true)
  })

  it('right-click offers a float-as-window toggle', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    const row = menuRow('Float as window')
    expect(row).toBeTruthy()
    row!.click()
    expect(wrapper.emitted('toggleFloating')).toBeTruthy()
  })

  it('right-click opens the context menu (teleported) with action items', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    // The menu is teleported to <body>; assert against the document.
    expect(document.body.textContent).toContain('Edit widget')
    // Sizing rows live one level down, in the View section's flyout — the flat
    // list had grown past twenty rows.
    expect(menuRow('Maximize')).toBeUndefined()
    await openMenuSection('View')
    expect(menuRow('Maximize')).toBeTruthy()
  })

  it('shows + and - on the zoom flyout', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    await openMenuSection('Zoom')
    expect(menuRow('Zoom in')?.querySelector('[value="+"]')).toBeTruthy()
    expect(menuRow('Zoom out')?.querySelector('[value="-"]')).toBeTruthy()
  })

  it('minimizes from the header to half the current size', async () => {
    const wrapper = await mount()
    // Stored geom is 300×240 on a 1000×800 canvas → half is 150×120.
    await wrapper.find('[aria-label="Minimize widget"]').trigger('click')
    const updates = wrapper.emitted('update') as Array<[Record<string, number>]> | undefined
    expect(updates).toBeTruthy()
    const patch = updates!.find(([p]) => 'fw' in p && 'fh' in p)?.[0]
    expect(patch).toEqual({ fw: 0.15, fh: 0.15 })
  })

  // The header has two publish doors, each with its own modal: the community icon
  // posts the widget for free, the marketplace icon sells it. Both open AT ONCE: the
  // library copy (which carries the version history and provenance stamp) and the
  // Sell door's thumbnail are made while the author fills the form, never before.
  it('sells from the header: the Sell dialog opens before the library copy exists', async () => {
    // A copy that never finishes: the dialog must not be waiting on it.
    saveWidgetToLibrary.mockReturnValueOnce(new Promise(() => {}))
    const wrapper = await mount()

    await wrapper.find('[aria-label="Sell on Marketplace"]').trigger('click')

    const host = shareHostState()
    await vi.waitFor(() => {
      expect(host.open.value).toBe(true)
      expect(host.request.value).toMatchObject({ kind: 'widget', title: 'W', versionCount: 1 })
    })
    // Still made, in the background.
    expect(saveWidgetToLibrary).toHaveBeenCalledWith('w1', 'W')
    expect(host.postOpen.value).toBe(false)
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('posts from the header: the community post opens before the library copy exists', async () => {
    saveWidgetToLibrary.mockReturnValueOnce(new Promise(() => {}))
    const wrapper = await mount()

    await wrapper.find('[aria-label="Post to community"]').trigger('click')

    const host = shareHostState()
    await vi.waitFor(() => {
      expect(host.postOpen.value).toBe(true)
      expect(host.postRequest.value).toMatchObject({ kind: 'other', title: 'W', widgetId: 'w1' })
    })
    // The copy is handed over still pending; the post waits for it only on Post.
    expect(host.postRequest.value?.entry).toBeUndefined()
    expect(host.postRequest.value?.entryReady).toBeInstanceOf(Promise)
    expect(host.open.value).toBe(false)
  })

  it('offers no publish doors on a website starter (only real widgets can be posted or sold)', async () => {
    const { embedWidgetCode } = await import('~/utils/dashboard/embedWidget')
    activeCode.value = embedWidgetCode({ url: 'https://example.com/' })
    const wrapper = await mount({ widget: { title: 'example.com' } })
    await flushPromises()

    expect(wrapper.find('[aria-label="Sell on Marketplace"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Post to community"]').exists()).toBe(false)
  })

  it('uses the live widget title, not the stored one', async () => {
    getWidgetRecord.mockResolvedValue({ ...libraryEntry, id: 'w1', title: 'Old name' })
    const wrapper = await mount({ widget: { title: 'Renamed widget' } })

    await wrapper.find('[aria-label="Sell on Marketplace"]').trigger('click')

    const host = shareHostState()
    await vi.waitFor(() => {
      expect(saveWidgetToLibrary).toHaveBeenCalledWith('w1', 'Renamed widget')
      expect(host.request.value).toMatchObject({ title: 'Renamed widget' })
    })
  })

  it('opens auth before either door when signed out', async () => {
    authUserId.value = null
    const wrapper = await mount()

    await wrapper.find('[aria-label="Sell on Marketplace"]').trigger('click')
    await wrapper.find('[aria-label="Post to community"]').trigger('click')

    expect(openAuth).toHaveBeenCalledWith('email')
    expect(saveWidgetToLibrary).not.toHaveBeenCalled()
    expect(shareHostState().open.value).toBe(false)
    expect(shareHostState().postOpen.value).toBe(false)
  })

  it('shows the drag-to-link port only with other siblings', async () => {
    // The label is the USER-facing copy, which says "wire" — the code around it all
    // says `link` (linkPick, canLink, onLinkPortDown) and always has. Selecting on
    // the rendered aria-label means this test tracks the copy, not the identifier.
    const sel = '[aria-label="Drag to wire to another widget"]'
    const alone = await mount()
    expect(alone.find(sel).exists()).toBe(false)

    const withPeers = await mount({ siblings: [widget, { ...widget, id: 'w2' }] })
    expect(withPeers.find(sel).exists()).toBe(true)
  })

  // A wire at work is visible: a wired widget's port stays shown, and pings when a wire
  // delivers into it — only for deliveries after the box mounted (a remount isn't news).
  it('keeps a wired widget\'s port visible and pings it when a wire delivers', async () => {
    const sel = '[aria-label="Drag to wire to another widget"]'
    useLinks().links.value = [{ id: 'Lw', sourceWidgetId: 'w0', targetWidgetId: 'w1', title: 't', enabled: true, bidirectional: false, versions: [], activeVersionId: null, createdAt: 0, updatedAt: 0 }]
    const bus = useWidgetBus()
    bus.emitFromLink('Lw', 'B', 'symbol', 'OLD')   // before mount: not news

    const wrapper = await mount({ siblings: [widget, { ...widget, id: 'w2' }], wired: true })
    const port = wrapper.find(sel)
    expect(port.classes()).toContain('opacity-60')
    expect(port.find('.wire-ping').exists()).toBe(false)

    await new Promise((r) => setTimeout(r, 300))   // past the activity throttle window
    bus.emitFromLink('Lw', 'B', 'symbol', 'BTC')
    await nextTick()
    expect(wrapper.find(sel).find('.wire-ping').exists()).toBe(true)
  })

  it('leaves an unwired widget\'s port hidden until hover', async () => {
    const sel = '[aria-label="Drag to wire to another widget"]'
    const wrapper = await mount({ siblings: [widget, { ...widget, id: 'w2' }] })
    expect(wrapper.find(sel).classes()).toContain('opacity-0')
  })

  it('reads canvas size + siblings from the injected context (no props)', async () => {
    // Belt-and-suspenders for #21: geometry uses the provided context size, and the
    // link port keys off the context's topLevelItems, not any prop.
    const wrapper = await mount({ siblings: [widget, { ...widget, id: 'w2' }] })
    const style = wrapper.find('div.absolute').attributes('style') ?? ''
    expect(style).toContain('width: 300px') // fw 0.3 * ctx width 1000
  })

  it.each([false, true])('tracks a multi-drag through a transform without the geometry glide (collapsed=%s)', async collapsed => {
    const groupDragIds = ref<readonly string[]>([])
    const wrapper = await mount({ groupDragIds, widget: { collapsed } })
    try {
      const root = wrapper.find('[data-widget-id="w1"]')
      await vi.waitFor(() => expect(root.classes()).toContain('duration-300'))
      groupDragIds.value = ['w1', 'peer']
      await nextTick()
      expect(root.classes()).not.toContain('duration-300')
      await wrapper.setProps({ widget: { ...widget, collapsed, fx: .22, fy: .18 } })
      const style = root.attributes('style') ?? ''
      expect(style).toContain('left: 100px')
      expect(style).toContain('top: 80px')
      expect(style).toContain('transform: translate(120px, 64px)')
      expect(style).toContain('will-change: transform')
      groupDragIds.value = []
      await nextTick()
      expect(root.classes()).toContain('duration-300')
      expect(root.attributes('style')).toContain('left: 220px')
      expect(root.attributes('style')).toContain('top: 144px')
      expect(root.attributes('style')).not.toContain('translate(')
    } finally { wrapper.unmount() }
  })
  // ---- Rerender + move ----------------------------------------------------
  it('the header rerender button bumps this widget rebuild counter', async () => {
    const { rev } = useWidgetRerender()
    const wrapper = await mount()
    const before = rev('w1')

    await wrapper.find('[aria-label="Rerender widget"]').trigger('click')

    // The counter is folded into WidgetsRuntime's iframe key, so a bump tears the
    // sandbox down and boots the same code again.
    expect(rev('w1')).toBe(before + 1)
  })

  it('cannot rerender while the widget shows its prompt (no iframe to restart)', async () => {
    const wrapper = await mount()
    useWidgetView().set('w1', 'prompt')
    await nextTick()
    expect(wrapper.find('[aria-label="Rerender widget"]').attributes('disabled')).toBeDefined()
    useWidgetView().set('w1', 'ui')
  })

  // The builder's editor tabs moved off the header into a hover footer that slides
  // up over the body. The header must not carry them any more…
  it('keeps the editor tabs out of the header bar — all but Chat', async () => {
    activeCode.value = PROGRAM
    const wrapper = await mount()
    await flushPromises()
    const header = wrapper.find('.widget-hdr')
    expect(header.find('[aria-label="Chat"]').exists()).toBe(true)
    expect(header.find('[aria-label="Code"]').exists()).toBe(false)
  })

  // …and the footer carries them, overlaying the body (absolute, header-height).
  it('the hover footer opens the builder on the tab that was clicked', async () => {
    const view = useWidgetView()
    view.set('w1', 'ui')
    activeCode.value = PROGRAM
    const wrapper = await mount()
    // The footer waits for the code: only a CODE widget carries it.
    await flushPromises()
    const footer = wrapper.find('.widget-ftr')
    expect(footer.exists()).toBe(true)
    expect(footer.classes()).toContain('h-7')
    expect(wrapper.find('.widget-ftr-track').classes()).toEqual(expect.arrayContaining(['absolute', 'bottom-0']))

    // Buttons mount on the box's first pointer contact, like the header's cluster.
    expect(footer.find('[aria-label="Code"]').exists()).toBe(false)
    await wrapper.find('[data-widget-id="w1"]').trigger('pointerenter')
    await nextTick()

    await wrapper.find('.widget-ftr [aria-label="Code"]').trigger('click')
    await nextTick()
    expect(view.get('w1')).toBe('prompt')
    expect(useWidgetEditorTab().get('w1')).toBe('code')
    // Under the builder the bar stays, pinned in the flow after the body (an overlay
    // there would sit on the chat composer), and carries the way back.
    const pinned = wrapper.find('.widget-ftr-track')
    expect(pinned.exists()).toBe(true)
    expect(pinned.classes()).not.toContain('absolute')
    expect(pinned.element.previousElementSibling?.contains(wrapper.get('[data-widget-body="w1"]').element)).toBe(true)
    // …and tells the builder to drop its own tab strip, rather than show every tab twice.
    expect(wrapper.findComponent(WidgetsView).props('footerTabs')).toBe(true)
    await pinned.find('[aria-label="Show widget"]').trigger('click')
    expect(view.get('w1')).toBe('ui')
  })

  // The builder's own strip used to mark Terminal when the running version logged
  // errors; the footer replaces that strip, so it carries the mark.
  it('marks the footer\'s Terminal while the running version has logged errors', async () => {
    activeCode.value = PROGRAM
    logs.value = [{ level: 'error', message: 'boom', ts: 1 }, { level: 'log', message: 'ok', ts: 2 }]
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.findComponent({ name: 'DashboardWidgetBoxFooter' }).props('logErrors')).toBe(1)
  })

  // With no footer (here: a photo), the builder keeps its strip — it is the only way
  // to the other tabs and back to the widget.
  it('lets the builder keep its own tab strip when there is no footer', async () => {
    activeCode.value = imageWidgetCode({ url: 'https://cdn.example.com/a.png', title: 'a' })
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.find('.widget-ftr').exists()).toBe(false)
    expect(wrapper.findComponent(WidgetsView).props('footerTabs')).toBe(false)
  })

  // Toolbar-style: the pill is dragged along the bottom; where it lands is the widget's.
  it('a footer drag lands on the widget as footerPos', async () => {
    activeCode.value = PROGRAM
    const wrapper = await mount({ widget: { footerPos: 0.2 } })
    await flushPromises()
    const footer = wrapper.findComponent({ name: 'DashboardWidgetBoxFooter' })
    expect(footer.props('pos')).toBe(0.2)
    footer.vm.$emit('update:pos', 0.8)
    expect(wrapper.emitted('update')).toContainEqual([{ footerPos: 0.8 }])
  })

  // The builder's tabs are about a program: a photo, a website, an uploaded file, a
  // camera, a phone or a desktop has no footer — and neither does a widget whose code
  // has not been read yet.
  it('shows the footer only once the widget is known to be code', async () => {
    activeCode.value = imageWidgetCode({ url: 'https://cdn.example.com/a.png', title: 'a' })
    const photo = await mount()
    await flushPromises()
    expect(photo.find('.widget-ftr').exists()).toBe(false)

    activeCode.value = ''
    const empty = await mount()
    await flushPromises()
    expect(empty.find('.widget-ftr').exists()).toBe(false)
  })

  it('has no hover footer on a locked widget', async () => {
    const wrapper = await mount({ widget: { locked: true } })
    expect(wrapper.find('.widget-ftr').exists()).toBe(false)
  })

  it('the header chrome menu\'s editor-tabs switch still governs the footer', async () => {
    const items = useWidgetHeaderItems()
    items.toggle('editorTabs')
    try {
      const wrapper = await mount()
      expect(wrapper.find('.widget-ftr').exists()).toBe(false)
    } finally {
      items.showAll()
    }
  })

  it('offers "Move to…" in the context menu alongside the other screens', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    expect(document.body.textContent).toContain('Move to')
    expect(document.body.textContent).toContain('Rerender')
  })

  // Every context-menu action must actually run. "Edit widget" is the one that
  // was reported dead, and it's the same wiring as the header button.
  it('the context menu "Edit widget" entry switches to the prompt', async () => {
    const view = useWidgetView()
    view.set('w1', 'ui')

    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    await nextTick()

    const row = [...document.body.querySelectorAll('button')]
      .filter((b) => b.textContent?.includes('Edit widget')).at(-1)
    expect(row).toBeTruthy()

    row!.click()
    await nextTick()
    expect(view.get('w1')).toBe('prompt')
    view.set('w1', 'ui')
  })

  it('the context menu "Show widget" entry returns from the prompt', async () => {
    const view = useWidgetView()
    const wrapper = await mount()
    view.set('w1', 'prompt')
    await nextTick()

    await wrapper.find('div.absolute').trigger('contextmenu')
    await nextTick()

    const row = [...document.body.querySelectorAll('button')]
      .filter((b) => b.textContent?.includes('Show widget')).at(-1)
    expect(row).toBeTruthy()

    row!.click()
    await nextTick()
    expect(view.get('w1')).toBe('ui')
  })

  // The tile sits inside the box, and both toggle the selection on a modifier
  // press: left to bubble, one press selected and deselected in the same event.
  it.each([
    ['Shift', { shiftKey: true }],
    ['Ctrl', { ctrlKey: true }]
  ])('a %s-click on a tile selects it — once — and does not open it', async (_name, mod) => {
    const selection = useWidgetSelection()
    selection.clear()
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.3, fh: 0.3 } } })
    const patches = () => (wrapper.emitted('update') ?? []).map((e) => e[0] as Record<string, unknown>)
    try {
      const tile = wrapper.find('.widget-tile')
      await tile.trigger('pointerdown', { button: 0, ...mod })
      await tile.trigger('click', { ...mod })

      expect(selection.selectedIds.value).toEqual(['w1'])
      expect(patches().some((p) => p.tiled === false)).toBe(false)

      await tile.trigger('pointerdown', { button: 0, ...mod })
      expect(selection.selectedIds.value).toEqual([])
    } finally {
      selection.clear()
      wrapper.unmount()
    }
  })

  it('a tiled widget opens up when a menu action needs its body', async () => {
    const view = useWidgetView()
    view.set('w1', 'ui')
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.3, fh: 0.3 } } })

    await wrapper.find('div.absolute').trigger('contextmenu')
    await nextTick()

    const row = [...document.body.querySelectorAll('button')]
      .filter((b) => b.textContent?.includes('Edit widget')).at(-1)
    expect(row).toBeTruthy()

    row!.click()
    await nextTick()

    // Switching to the Builder is meaningless while the body is unmounted, so
    // the tile has to open as part of the same action.
    const patches = (wrapper.emitted('update') ?? []).map((e) => e[0] as Record<string, unknown>)
    expect(patches.some((p) => p.tiled === false)).toBe(true)
    expect(view.get('w1')).toBe('prompt')
    view.set('w1', 'ui')
  })

  // Double-click belongs to the header bar and nowhere else — the body is the
  // widget's own surface, and it may want double-click for itself.
  it('double-clicking the header bar maximizes', async () => {
    const wrapper = await mount()
    const header = wrapper.find('[data-widget-header], .no-callout')
    expect(header.exists()).toBe(true)

    const before = wrapper.find('div.absolute').attributes('style')
    await header.trigger('dblclick')
    await nextTick()
    expect(wrapper.find('div.absolute').attributes('style')).not.toBe(before)
  })

  it('double-clicking a header button does not maximize', async () => {
    const wrapper = await mount()
    const before = wrapper.find('div.absolute').attributes('style')

    await wrapper.find('[aria-label="Rerender widget"]').trigger('dblclick')
    await nextTick()
    expect(wrapper.find('div.absolute').attributes('style')).toBe(before)
  })

  // A tile is a state, not just a small box: the body unmounts so a parked
  // widget stops costing anything, and clicking it opens it back to its old
  // size rather than fullscreen.
  it('collapsing to a tile unmounts the body and remembers the size', async () => {
    const wrapper = await mount()
    await wrapper.find('[aria-label="Collapse to tile"]').trigger('click')
    await nextTick()

    const patch = wrapper.emitted('update')?.at(-1)?.[0] as Record<string, unknown>
    expect(patch.tiled).toBe(true)
    expect(patch.tileRestore).toEqual({ fw: 0.3, fh: 0.3 })

    await wrapper.setProps({ widget: { ...widget, ...patch } })
    expect(wrapper.find('.widget-tile').exists()).toBe(true)
    expect(wrapper.findComponent(WidgetsView).exists()).toBe(false)
  })

  it('the View menu collapses to a tile and opens the remembered size', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    await openMenuSection('View')
    const collapse = menuRow('Collapse to tile')
    expect(collapse).toBeTruthy()
    collapse!.click()
    await nextTick()

    const tiled = wrapper.emitted('update')?.at(-1)?.[0] as Partial<Widget>
    expect(tiled.tiled).toBe(true)
    await wrapper.setProps({ widget: { ...widget, ...tiled } })
    await wrapper.find('div.absolute').trigger('contextmenu')
    await openMenuSection('View')
    const open = menuRow('Open widget')
    expect(open).toBeTruthy()
    open!.click()
    await nextTick()

    expect(wrapper.emitted('update')?.at(-1)?.[0]).toMatchObject({
      tiled: false, fw: 0.3, fh: 0.3
    })
  })

  it.each([false, true])('a saved tile handles commands immediately and respects locked=%s', async (locked) => {
    const wrapper = await mount({ widget: {
      tiled: true, locked, tileRestore: { fw: 0.42, fh: 0.36 }
    } })
    const focus = useWidgetFocus()
    focus.focusedWidgetId.value = 'w1'
    try {
      // A saved tile never mounts WidgetsView, which normally registers the
      // keyboard/Copilot dispatcher. Its host must register on the first render.
      focus.dispatchAction('toggle-tile')
      await nextTick()
      const patches = (wrapper.emitted('update') ?? []).map(event => event[0] as Partial<Widget>)
      if (locked) expect(patches.some(patch => patch.tiled === false)).toBe(false)
      else expect(patches.at(-1)).toMatchObject({ tiled: false, fw: 0.42, fh: 0.36 })
    } finally {
      focus.focusedWidgetId.value = null
      wrapper.unmount()
    }
  })

  it('a tiled widget renders the tile instead of the widget body', async () => {
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.3, fh: 0.3 } } })
    expect(wrapper.find('.widget-tile').exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'WidgetsView' }).exists()).toBe(false)
  })

  it('clicking a tile restores the remembered size, not fullscreen', async () => {
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.42, fh: 0.36 } } })
    await wrapper.find('.widget-tile').trigger('click')

    const patch = wrapper.emitted('update')?.at(-1)?.[0] as Record<string, unknown>
    expect(patch.tiled).toBe(false)
    expect(patch.fw).toBe(0.42)
    expect(patch.fh).toBe(0.36)
  })

  // A tile has no header, so it is its own drag handle. Dragging it must not
  // also count as the click that opens it.
  it('dragging a tile moves it instead of opening it', async () => {
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.3, fh: 0.3 } } })
    const tile = wrapper.find('.widget-tile')

    await tile.trigger('pointerdown', { clientX: 100, clientY: 100, button: 0 })
    await tile.trigger('click', { clientX: 160, clientY: 140 })

    const patches = (wrapper.emitted('update') ?? []).map((e) => e[0] as Record<string, unknown>)
    expect(patches.some((p) => p.tiled === false)).toBe(false)
  })

  // A tile is a fixed square: nothing may resize it, or the collapse quietly
  // comes undone.
  it('a tile has no resize grips and cannot be minimized further', async () => {
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.3, fh: 0.3 } } })

    expect(wrapper.find('.grip').exists()).toBe(false)

    await wrapper.find('div.absolute').trigger('contextmenu')
    await nextTick()
    await openMenuSection('View')
    expect(menuRow('Minimize')?.hasAttribute('disabled')).toBe(true)
  })

  it('a tile can be renamed in place', async () => {
    const wrapper = await mount({ widget: { tiled: true, tileRestore: { fw: 0.3, fh: 0.3 } } })

    // `.line-clamp-2` is the label itself — a bare `span` would match the icon.
    await wrapper.find('.widget-tile .line-clamp-2').trigger('dblclick')
    const input = wrapper.find('.widget-tile input')
    expect(input.exists()).toBe(true)

    await input.setValue('Renamed')
    await input.trigger('keydown.enter')

    const patches = (wrapper.emitted('update') ?? []).map((e) => e[0] as Record<string, unknown>)
    expect(patches.some((p) => p.title === 'Renamed')).toBe(true)
  })

  // A Link can now cross screens/workspaces; DashboardCanvas can't draw a line to a
  // widget that isn't on this canvas, so it hands WidgetBox a header pill
  // instead (see offScreenLinksByWidget in DashboardCanvas.vue).
  describe('off-screen link badge', () => {
    it('stays hidden with nothing off-screen', async () => {
      const wrapper = await mount()
      expect(wrapper.find('.off-screen-link-badge').exists()).toBe(false)
    })

    it('shows a count and the target title once a Link points off-screen', async () => {
      const wrapper = await mount({
        offScreenLinks: [
          { linkId: 'L1', otherId: 'w9', otherTitle: 'Ticker', otherDashboardId: 'd9', otherWorkspaceId: 'ws9' }
        ]
      })

      const badge = wrapper.find('.off-screen-link-badge')
      expect(badge.exists()).toBe(true)
      await badge.trigger('click')
      expect(document.body.textContent).toContain('Ticker')
      expect(document.body.textContent).toContain('Jump to screen')
    })

    it('shows the badge count once more than one Link points off-screen', async () => {
      const wrapper = await mount({
        offScreenLinks: [
          { linkId: 'L1', otherId: 'w9', otherTitle: 'Ticker', otherDashboardId: 'd9', otherWorkspaceId: 'ws9' },
          { linkId: 'L2', otherId: 'w8', otherTitle: 'News', otherDashboardId: 'd8', otherWorkspaceId: 'ws9' }
        ]
      })

      expect(wrapper.find('.off-screen-link-badge').text()).toContain('2')
    })
  })
})

// While a box glides to a new rect (any change not under the pointer), its body is pinned
// to one size so the widget iframe is resized once, not once per frame of the transition.
describe('WidgetBox body freeze', () => {
  it('pins the body to the larger size per axis during a glide and releases it on settle', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 210, width: 300, height: 210, toJSON: () => ({})
    } as DOMRect)
    try {
      const wrapper = await mount()
      const view = () => wrapper.find('[data-widget-body]')
      expect(view().attributes('style') ?? '').not.toContain('width')

      // Grow in width (300 → 500px), shrink in height (240 → 160px): the body takes the
      // final width at once (a reveal) and keeps its current height (a crop).
      await wrapper.setProps({ widget: { ...widget, fw: 0.5, fh: 0.2 } })
      await nextTick()
      const pinned = view().attributes('style') ?? ''
      expect(pinned).toContain('width: 500px')
      expect(pinned).toContain('height: 210px')
      // `flex: none`, as the DOM reports it (longhands in happy-dom).
      expect(pinned).toMatch(/flex: none|flex-grow: 0/)

      await wrapper.find('div.absolute').trigger('transitionend')
      await nextTick()
      expect(view().attributes('style') ?? '').not.toContain('width: 500px')
    } finally {
      rect.mockRestore()
    }
  })

  // A LIVE resize reflows the body on a 150ms clock, not every frame (see RESIZE_STEP_MS).
  it('pins the body during a live resize and lets it catch up on a clock, then releases it', async () => {
    vi.useFakeTimers()
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 210, width: 300, height: 210, toJSON: () => ({})
    } as DOMRect)
    try {
      const wrapper = await mount()
      const view = () => wrapper.find('[data-widget-body]')
      const grip = wrapper.find('.grip-corner')
      await grip.trigger('pointerdown', { clientX: 300, clientY: 240, button: 0, pointerId: 1 })
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 340, clientY: 260, pointerId: 1 }))
      await nextTick()
      // The parent applies the new fractions while the gesture is live.
      await wrapper.setProps({ widget: { ...widget, fw: 0.5, fh: 0.3 } })
      await nextTick()
      const pinned = view().attributes('style') ?? ''
      expect(pinned).toContain('width: 300px')
      expect(pinned).toContain('height: 210px')
      await vi.advanceTimersByTimeAsync(200)
      await nextTick()
      expect(view().attributes('style') ?? '').toContain('width: 500px')
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 340, clientY: 260, pointerId: 1 }))
      await nextTick()
      expect(view().attributes('style') ?? '').not.toContain('width: 500px')
    } finally {
      rect.mockRestore()
      vi.useRealTimers()
    }
  })

  it('does not pin a box that only moved', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 210, width: 300, height: 210, toJSON: () => ({})
    } as DOMRect)
    try {
      const wrapper = await mount()
      await wrapper.setProps({ widget: { ...widget, fx: 0.4, fy: 0.3 } })
      await nextTick()
      expect(wrapper.find('[data-widget-body]').attributes('style') ?? '').not.toContain('width')
    } finally {
      rect.mockRestore()
    }
  })
})

