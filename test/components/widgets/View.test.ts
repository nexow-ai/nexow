import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import WidgetView from '~/components/widgets/View.vue'
import AppNotDeployedStrip from '~/components/widgets/app/AppNotDeployedStrip.vue'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { provideWidgetsActive } from '~/composables/widgets/useWidgetsActive'
import { embedWidgetCode } from '~/utils/dashboard/embedWidget'
import { rememberPoster, resetPosters } from '~/widgets/posters'
import { composerState } from '~/widgets/chatComposerState'
import { emitStoreChangeLocally } from '~/utils/persistence/crossTab'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { backendNotDeployedLog } from '~/widgets/apps/bridgeReplies'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'

// Keep the IndexedDB-backed composables light + deterministic (mirrors the
// WidgetBox suite). useWidgetView / useLinkPick / useWidgetFocus run for real
// against useState, which is fine in the nuxt test env.
const activeCode = ref('')
const activeFiles = ref<{ path: string; code: string }[]>([])
const loadCode = vi.fn(async () => null)
vi.mock('~/composables/widgets/useWidgetCode', () => ({
  useWidgetCode: vi.fn(() => ({ activeCode, activeFiles, activeVersionId: ref<string | null>(null), loadCode }))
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

// The version record behind the "you aren't on the latest version" prompt. Hoisted
// (not a ref) because a vi.mock factory is evaluated before this file's own bindings
// exist; `record: null` falls through to the real IndexedDB read every other test in
// this suite relies on.
const dbState = vi.hoisted(() => ({
  record: null as { widgetId: string, activeVersionId: string, versions: { id: string, prompt: string, code: string, createdAt: number }[] } | null,
  ran: [] as string[]
}))
vi.mock('~/widgets/db', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    getWidgetRecord: async (id: string) =>
      dbState.record ?? (actual.getWidgetRecord as (i: string) => Promise<unknown>)(id),
    setActiveVersion: async (_id: string, versionId: string) => { dbState.ran.push(versionId) }
  }
})

const stubs = { WidgetsPromptPanel: true, WidgetsRuntime: true, WidgetsEmbedEditor: true }
const widget = { id: 'wv1', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, title: 'W', locked: false }

beforeEach(() => {
  activeCode.value = ''
  activeFiles.value = []
  dbState.record = null
  dbState.ran = []
  resetPosters()
  useWidgetVersionPick().clear('run1')
  useWidgetVersionPick().clear('run2')
  useWidgetVersionPick().clear('run3')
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

  // The runtime can only link the files it is handed. The dashboard host used to bind
  // `:code` alone, so every multi-file version — however well it was built and stored —
  // failed with "index.js imports './lib/x.js' but there is no lib/x.js in this widget".
  it('hands the runtime the active version\'s whole file tree, not just the entry', async () => {
    const tree = [
      { path: 'index.js', code: "import { x } from './lib/x.js'\nexport function render(){}" },
      { path: 'lib/x.js', code: 'export const x = 1' }
    ]
    activeCode.value = tree[0]!.code
    activeFiles.value = tree
    const wrapper = await mount({ widget: { ...widget, id: 'tree1' } })
    const runtime = wrapper.findComponent({ name: 'WidgetsRuntime' })
    expect(runtime.exists()).toBe(true)
    expect(runtime.props('code')).toBe(tree[0]!.code)
    expect(runtime.props('files')).toEqual(tree)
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

  // Double-click to maximize belongs to the header bar alone (covered in
  // DashboardWidgetBoxHeader's own test). The body must stay out of it: a
  // widget generates its own UI and may want double-click for itself, and a
  // stray double-click while reading one shouldn't throw it fullscreen.
  it('does not maximize on dblclick in Builder (prompt) mode', async () => {
    useWidgetView().set('prompt-dbl', 'prompt')
    const wrapper = await mount({ widget: { ...widget, id: 'prompt-dbl' } })
    const panel = wrapper.find('widgets-prompt-panel-stub')
    expect(panel.exists()).toBe(true)

    await panel.trigger('dblclick')
    expect(wrapper.emitted('requestMaximize')).toBeFalsy()
  })

  // A widget the "Insert website" tile wrote is a fixed module around one URL, so
  // "Edit widget" on it means "show me a different site". Sending it to the prompt
  // composer put a language model between the user and a field they typed
  // themselves — slow, billed, and free to come back different.
  it('edits the URL, not the code, on a website widget', async () => {
    activeCode.value = embedWidgetCode({ url: 'https://example.com/' })
    useWidgetView().set('embed1', 'prompt')
    const wrapper = await mount({ widget: { ...widget, id: 'embed1' } })

    expect(wrapper.find('widgets-embed-editor-stub').exists()).toBe(true)
    expect(wrapper.find('widgets-prompt-panel-stub').exists()).toBe(false)
  })

  // The whole point of routing by code shape rather than by a flag on the widget:
  // a generated widget that happens to embed a site has logic a URL field cannot
  // express, and must keep its builder.
  it('still opens the builder for a generated widget that embeds a site', async () => {
    activeCode.value = `export async function render(ctx) {
  await ctx.embed.web({ url: 'https://example.com/', title: 'Example' });
}
`
    useWidgetView().set('embed2', 'prompt')
    const wrapper = await mount({ widget: { ...widget, id: 'embed2' } })

    expect(wrapper.find('widgets-embed-editor-stub').exists()).toBe(false)
    expect(wrapper.find('widgets-prompt-panel-stub').exists()).toBe(true)
  })

  // Turning a website widget into something else is still allowed — it just has to
  // be asked for.
  it('hands a website widget to the builder on request', async () => {
    activeCode.value = embedWidgetCode({ url: 'https://example.com/' })
    useWidgetView().set('embed3', 'prompt')
    const wrapper = await mount({ widget: { ...widget, id: 'embed3' } })

    await wrapper.findComponent({ name: 'WidgetsEmbedEditor' }).vm.$emit('open-builder')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('widgets-prompt-panel-stub').exists()).toBe(true)
    expect(wrapper.find('widgets-embed-editor-stub').exists()).toBe(false)
  })
})

describe('WidgetView — collapse shortcuts', () => {
  it('requests a tile separately from the existing title-collapse action', async () => {
    const id = 'tile-shortcut'
    activeCode.value = 'export function render(){}'
    useWidgetView().set(id, 'ui')
    const wrapper = await mount({ widget: { ...widget, id } })
    const focus = useWidgetFocus()
    focus.focusedWidgetId.value = id

    try {
      focus.dispatchAction('toggle-tile')
      expect(wrapper.emitted('requestToggleTile')).toEqual([[]])
      expect(wrapper.emitted('requestToggleCollapse')).toBeUndefined()

      focus.dispatchAction('toggle-collapse')
      expect(wrapper.emitted('requestToggleCollapse')).toEqual([[]])
      expect(wrapper.emitted('requestToggleTile')).toHaveLength(1)
    } finally {
      wrapper.unmount()
      focus.focusedWidgetId.value = null
    }
  })

  it('ignores both collapse actions when the widget is locked', async () => {
    const id = 'locked-tile-shortcut'
    activeCode.value = 'export function render(){}'
    const wrapper = await mount({ widget: { ...widget, id, locked: true }, isLocked: true })
    const focus = useWidgetFocus()
    focus.focusedWidgetId.value = id

    try {
      focus.dispatchAction('toggle-tile')
      focus.dispatchAction('toggle-collapse')
      expect(wrapper.emitted('requestToggleTile')).toBeUndefined()
      expect(wrapper.emitted('requestToggleCollapse')).toBeUndefined()
    } finally {
      wrapper.unmount()
      focus.focusedWidgetId.value = null
    }
  })
})

// ---- A build landing --------------------------------------------------------
// A landed build shows the running widget, unless the user queued more prompts behind
// it: then the conversation stays on screen until the last of them lands.
describe('WidgetView — a build landing', () => {
  it('shows the widget, but keeps the chat open while prompts are queued behind the build', async () => {
    const id = 'land1'
    activeCode.value = 'export function render(){}'
    await mount({ widget: { ...widget, id } })
    const view = useWidgetView()
    const { revision } = useWidgetGeneration(id)
    view.set(id, 'prompt')

    composerState(id).queue.value = [{ id: 'q1', text: 'make it green', at: 1 }]
    revision.value++
    await flushPromises()
    expect(view.get(id)).toBe('prompt')

    composerState(id).queue.value = []
    revision.value++
    await flushPromises()
    expect(view.get(id)).toBe('ui')
  })

  // The LIVE failure: a build that finished on the SERVER lands a new widget's first code
  // through the store, not the revision. Flipping to the UI then unmounted the chat panel
  // with a prompt still queued behind that build.
  it('keeps the chat open when a server build lands the first code with a prompt queued', async () => {
    const id = 'land2'
    await mount({ widget: { ...widget, id } })
    const view = useWidgetView()
    view.set(id, 'prompt')
    composerState(id).queue.value = [{ id: 'q1', text: 'make it green', at: 1 }]
    loadCode.mockImplementationOnce(async () => { activeCode.value = 'export function render(){}'; return null })
    emitStoreChangeLocally('widgets', id)
    await flushPromises()
    expect(view.get(id)).toBe('prompt')
    composerState(id).queue.value = []
  })

  it('still shows the widget when a server build lands the first code and nothing is queued', async () => {
    const id = 'land3'
    await mount({ widget: { ...widget, id } })
    const view = useWidgetView()
    view.set(id, 'prompt')
    loadCode.mockImplementationOnce(async () => { activeCode.value = 'export function render(){}'; return null })
    emitStoreChangeLocally('widgets', id)
    await flushPromises()
    expect(view.get(id)).toBe('ui')
  })
})

// ---- "You aren't on the latest version" ------------------------------------
// The builder's version rail moves a READING head, not the running code, so coming
// back to the widget with the head parked on an older commit leaves one open
// question. It is asked here, where the answer takes effect, and only here — asking
// inside the builder would ask about a version the rail is already pointing at.
describe('WidgetView — version run prompt', () => {
  const record = (activeVersionId: string) => ({
    widgetId: 'run1',
    activeVersionId,
    versions: [
      { id: 'v1', prompt: 'first', code: 'a', createdAt: 1 },
      { id: 'v2', prompt: 'second', code: 'b', createdAt: 2 }
    ]
  })

  it('asks which build to run when the reading head is on an older commit', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v2')
    useWidgetVersionPick().pick('run1', 'v1')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    const prompt = wrapper.find('[data-version-run-prompt]')
    expect(prompt.exists()).toBe(true)
    // Numbered the way the rail numbers it, so the button names the node clicked.
    expect(prompt.text()).toContain('v0')
    expect(prompt.text()).toContain('Run latest')
  })

  it('says nothing when the reading head is already on the newest build', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v2')
    useWidgetVersionPick().pick('run1', 'v2')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    expect(wrapper.find('[data-version-run-prompt]').exists()).toBe(false)
  })

  it('says nothing at all when nothing has been picked', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v1')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    expect(wrapper.find('[data-version-run-prompt]').exists()).toBe(false)
  })

  // "Run latest" also puts the READING head back on the newest build: the builder's
  // tabs should not keep showing v1's source once the user has said run v2.
  it('runs the newest build and follows it again', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v1')
    useWidgetVersionPick().pick('run1', 'v1')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    await wrapper.findAll('[data-version-run-prompt] button')[0]!.trigger('click')
    await flushPromises()

    expect(dbState.ran).toEqual(['v2'])
    expect(useWidgetVersionPick().pickedId('run1')).toBeNull()
    expect(wrapper.find('[data-version-run-prompt]').exists()).toBe(false)
  })

  // "Run v0" keeps the pick — it IS what the Code and Wires tabs are showing — but
  // settles the question, so coming back doesn't re-litigate a decision just made.
  it('runs the picked build and stops asking about it', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v2')
    useWidgetVersionPick().pick('run1', 'v1')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    await wrapper.findAll('[data-version-run-prompt] button')[1]!.trigger('click')
    await flushPromises()

    expect(dbState.ran).toEqual(['v1'])
    expect(useWidgetVersionPick().pickedId('run1')).toBe('v1')
    expect(wrapper.find('[data-version-run-prompt]').exists()).toBe(false)
  })

  // A chat chip keeps its versionId forever while local history is pruned, so a pick
  // can outlive the version it names. Offering to run code that is gone is worse
  // than not asking.
  it('does not ask about a version that has been pruned away', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v2')
    useWidgetVersionPick().pick('run1', 'gone')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    expect(wrapper.find('[data-version-run-prompt]').exists()).toBe(false)
  })

  // Inside the builder the rail itself says which version is being read; the prompt
  // belongs to the moment the widget is about to render.
  it('stays out of the way while the builder is open', async () => {
    activeCode.value = 'export function render(){}'
    dbState.record = record('v2')
    useWidgetVersionPick().pick('run1', 'v1')
    useWidgetView().set('run1', 'prompt')
    const wrapper = await mount({ widget: { ...widget, id: 'run1' } })
    await flushPromises()

    expect(wrapper.find('[data-version-run-prompt]').exists()).toBe(false)
    useWidgetView().set('run1', 'ui')
  })

  // The still a booting widget stands behind comes from the device's warm copy of the
  // account's previews, which the boot primes before the canvas mounts. The box's only
  // job is to hand it to the runtime.
  describe('the boot poster', () => {
    it('hands the widget its own stored still to the runtime', async () => {
      activeCode.value = 'export function render(){}'
      rememberPoster('post1', 'data:image/jpeg;base64,AAAA')
      const wrapper = await mount({ widget: { ...widget, id: 'post1' } })
      await flushPromises()

      const runtime = wrapper.findComponent({ name: 'WidgetsRuntime' })
      expect(runtime.exists()).toBe(true)
      expect(runtime.props('poster')).toBe('data:image/jpeg;base64,AAAA')
    })

    it('passes nothing for a widget that has never been captured', async () => {
      activeCode.value = 'export function render(){}'
      const wrapper = await mount({ widget: { ...widget, id: 'post2' } })
      await flushPromises()

      expect(wrapper.findComponent({ name: 'WidgetsRuntime' }).props('poster')).toBeNull()
    })

    // The read of a widget's code is what tells an empty box apart from an unread one.
    // With a still to show, the box shows THAT rather than announcing itself as empty.
    it('covers the box with the still while the code is still being read', async () => {
      activeCode.value = ''
      let release: () => void = () => {}
      loadCode.mockImplementationOnce(() => new Promise((r) => { release = () => r(null) }))
      rememberPoster('post3', 'data:image/jpeg;base64,BBBB')
      const wrapper = await mount({ widget: { ...widget, id: 'post3' } })
      await flushPromises()

      expect(wrapper.find('[data-widget-poster] img').attributes('src')).toBe('data:image/jpeg;base64,BBBB')
      expect(wrapper.text()).not.toContain('Build anything you imagine!')

      release()
      await flushPromises()
      // Read, and genuinely empty: the hero is the right answer after all.
      expect(wrapper.text()).toContain('Build anything you imagine!')
    })

    // Without a still there is nothing better to show than the hero, so the pre-read
    // window must behave exactly as it did before this existed.
    it('leaves the empty hero alone when there is no still', async () => {
      activeCode.value = ''
      const wrapper = await mount({ widget: { ...widget, id: 'post4' } })
      expect(wrapper.text()).toContain('Build anything you imagine!')
    })
  })
})

describe('WidgetView — the backend-not-deployed strip', () => {
  const strip = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent(AppNotDeployedStrip)
  const running = { WidgetsRuntime: { name: 'WidgetsRuntime', emits: ['log', 'backendMissing'], template: '<div class="runtime-stub" />' } }

  beforeEach(() => {
    activeCode.value = 'export function render() {}'
    activeFiles.value = [{ path: 'index.js', code: activeCode.value }]
    vi.stubGlobal('$fetch', vi.fn(async () => ({ own: null, canonical: null })))
  })

  it('never mounts for a pure-UI widget', async () => {
    const w = await mountSuspended(WidgetView, { props: { widget: { ...widget, id: 'pure' } }, global: { stubs: { ...stubs, ...running } } })
    await flushPromises()
    expect(strip(w).exists()).toBe(false)
  })

  it('mounts for an app widget, hears the bridge, and reboots the widget after a deploy', async () => {
    useWidgetAppState().value = { ...useWidgetAppState().value, wapp: { isApp: true } }
    const w = await mountSuspended(WidgetView, { props: { widget: { ...widget, id: 'wapp' } }, global: { stubs: { ...stubs, ...running } } })
    await vi.waitFor(() => expect(strip(w).exists()).toBe(true), { timeout: 10_000 })
    expect(strip(w).props('missed')).toBe(false)

    w.findComponent({ name: 'WidgetsRuntime' }).vm.$emit('backendMissing')
    await flushPromises()
    expect(strip(w).props('missed')).toBe(true)

    const before = useWidgetRerender().rev('wapp')
    strip(w).vm.$emit('deployed')
    await flushPromises()
    expect(useWidgetRerender().rev('wapp')).toBe(before + 1)
    expect(strip(w).props('missed')).toBe(false)
  })

  it('stays out of the editor', async () => {
    useWidgetAppState().value = { ...useWidgetAppState().value, wedit: { isApp: true } }
    useWidgetView().set('wedit', 'prompt')
    const w = await mountSuspended(WidgetView, { props: { widget: { ...widget, id: 'wedit' } }, global: { stubs } })
    await flushPromises()
    expect(strip(w).exists()).toBe(false)
  })
})

describe('WidgetView — the backend-not-deployed line', () => {
  it('reaches the log but never claims a repair turn: an AI turn cannot deploy anything', async () => {
    activeCode.value = 'export function render() {}'
    activeFiles.value = [{ path: 'index.js', code: activeCode.value }]
    const claim = vi.spyOn(await import('~/widgets/autoRepair'), 'claimAutoRepair')
    const { useWidgetLogs } = await import('~/composables/widgets/useWidgetLogs')
    const onLog = vi.fn()
    vi.mocked(useWidgetLogs).mockReturnValue({
      logs: ref<any[]>([]), activeVersionId: ref<string | null>('v1'), onLog, clearLogs: vi.fn(async () => {}), flushLogs: vi.fn(async () => {}), hydrateFor: vi.fn(async () => {})
    } as never)
    const w = await mountSuspended(WidgetView, { props: { widget: { ...widget, id: 'wlog' } }, global: { stubs: { ...stubs, WidgetsRuntime: { name: 'WidgetsRuntime', emits: ['log', 'backendMissing'], template: '<div class="runtime-stub" />' } } } })
    await flushPromises()
    const runtime = w.findComponent({ name: 'WidgetsRuntime' })
    runtime.vm.$emit('log', { level: 'error', message: backendNotDeployedLog('ctx.db.query', 'orders', true), time: 1 })
    expect(onLog).toHaveBeenCalledTimes(1)
    expect(claim).not.toHaveBeenCalled()
    runtime.vm.$emit('log', { level: 'error', message: 'TypeError: boom', time: 2 })
    expect(claim).toHaveBeenCalledTimes(1)
    claim.mockRestore()
  })
})
