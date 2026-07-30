import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetBox from '~/components/dashboard/WidgetBox.vue'
import { CANVAS_CONTEXT_KEY } from '~/composables/widgets/useCanvasContext'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { shareHostState } from '~/composables/marketplace/useShareHost'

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
vi.mock('~/composables/library/useWidgetLibrary', () => ({
  useWidgetLibrary: vi.fn(() => ({
    saveWidgetToLibrary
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

const widget = { id: 'w1', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, title: 'W', locked: false }
const libraryEntry = {
  id: 'lib-1',
  title: 'W',
  versions: [{ id: 'v1', code: 'export async function render() {}', createdAt: 1 }],
  activeVersionId: 'v1',
  createdAt: 1,
  updatedAt: 1
}

beforeEach(() => {
  activeCode.value = ''
  logs.value = []
  authUserId.value = 'user-1'
  saveWidgetToLibrary.mockResolvedValue(libraryEntry)
  // The share dialog is app-wide state, so one test's share must not leak into
  // the next. (Read via shareHostState, not useShareHost — the latter calls
  // useI18n and may only run inside a component setup.)
  const share = shareHostState()
  share.open.value = false
  share.request.value = null
  vi.clearAllMocks()
})

// Canvas size + siblings now come from the provided canvas context (#21), not props.
async function mount(opts: { siblings?: unknown[], widget?: Partial<typeof widget> } = {}) {
  return mountSuspended(WidgetBox, {
    props: { widget: { ...widget, ...opts.widget } },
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
          toContentPoint: () => null,
          edgeAutoScroll: () => {}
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

  it('minimizes from the header to half the current size', async () => {
    const wrapper = await mount()
    // Stored geom is 300×240 on a 1000×800 canvas → half is 150×120.
    await wrapper.find('[aria-label="Minimize widget"]').trigger('click')
    const updates = wrapper.emitted('update') as Array<[Record<string, number>]> | undefined
    expect(updates).toBeTruthy()
    const patch = updates!.find(([p]) => 'fw' in p && 'fh' in p)?.[0]
    expect(patch).toEqual({ fw: 0.15, fh: 0.15 })
  })

  // The header's share button opens THE share dialog — the same one the library,
  // bots, agents and themes panels open — rather than staging a community post.
  // A widget used to have two different "share" doors with two different outcomes;
  // the dialog covers the post as its opt-in and adds the marketplace listing.
  // Archiving to the library first is not incidental: the library entry is what
  // carries the version history and the provenance stamp a listing needs.
  it('archives to the library and opens the share dialog from the header', async () => {
    const wrapper = await mount()

    await wrapper.find('[aria-label="Share to community"]').trigger('click')

    const host = shareHostState()
    await vi.waitFor(() => {
      expect(saveWidgetToLibrary).toHaveBeenCalledWith('w1', 'W')
      expect(host.open.value).toBe(true)
      expect(host.request.value).toMatchObject({ kind: 'widget', title: 'W' })
    })
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('uses the live widget title when an existing library snapshot is shared', async () => {
    saveWidgetToLibrary.mockResolvedValueOnce({ ...libraryEntry, title: 'Old name' })
    const wrapper = await mount({ widget: { title: 'Renamed widget' } })

    await wrapper.find('[aria-label="Share to community"]').trigger('click')

    const host = shareHostState()
    await vi.waitFor(() => {
      expect(saveWidgetToLibrary).toHaveBeenCalledWith('w1', 'Renamed widget')
      expect(host.request.value).toMatchObject({ title: 'Renamed widget' })
    })
  })

  it('opens auth before sharing when signed out', async () => {
    authUserId.value = null
    const wrapper = await mount()

    await wrapper.find('[aria-label="Share to community"]').trigger('click')

    expect(openAuth).toHaveBeenCalledWith('email')
    expect(saveWidgetToLibrary).not.toHaveBeenCalled()
    expect(shareHostState().open.value).toBe(false)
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

  it('offers "Move to…" in the context menu alongside the other screens', async () => {
    const wrapper = await mount()
    await wrapper.find('div.absolute').trigger('contextmenu')
    expect(document.body.textContent).toContain('Move to')
    expect(document.body.textContent).toContain('Rerender')
  })
})
