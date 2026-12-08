import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetPromptPanel from '~/components/widgets/PromptPanel.vue'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'

// The prompt tab is now the agentic chat (WidgetsPromptChat, stubbed here). This
// suite covers PromptPanel's OWN responsibilities: mounting side effects, tab
// switching (Prompt / Code / Logs / Links), and re-emitting the chat's `rename`.
// The build/generate/auto-name flow moved into the chat and is tested in
// PromptChat.test.ts.

// --- Controlled version state (backs the Code tab + tab-visibility gate) -------
// `selectedVersion` is what the Code and Wires tabs render: the version the CHAT's
// rail is pointing at, which is not necessarily the one the widget is running.
const record = ref<any>(null)
const activeVersion = ref<any>(null)
const selectedVersion = ref<any>(null)
const latestVersion = ref<any>(null)
const isModified = vi.fn(() => false)
const refresh = vi.fn(async () => '')
const saveCode = vi.fn(async () => ({ savedVersion: true }))
const updateCurrent = vi.fn(async () => ({ savedVersion: true }))
type AddFilesResult = {
  savedVersion: boolean
  files: { path: string, code: string }[]
  error: string | null
  added: string[]
  replaced: string[]
  rejected: string[]
}
const addFiles = vi.fn<() => Promise<AddFilesResult>>(async () => ({
  savedVersion: true, files: [], error: null, added: ['lib/color.js'], replaced: [], rejected: []
}))
const select = vi.fn()

vi.mock('~/composables/widgets/useWidgetVersions', () => ({
  useWidgetVersions: vi.fn(() => ({
    record,
    loaded: ref(true),
    activeVersion: computed(() => activeVersion.value),
    selectedVersion: computed(() => selectedVersion.value ?? activeVersion.value),
    latestVersion: computed(() => latestVersion.value ?? activeVersion.value),
    isLatestSelected: computed(() => {
      const latest = latestVersion.value ?? activeVersion.value
      if (!latest) return true
      return (selectedVersion.value ?? activeVersion.value)?.id === latest.id
    }),
    history: computed(() => (record.value?.versions ?? []).slice().reverse()),
    select,
    generating: ref(false),
    isModified,
    refresh,
    saveCode,
    updateCurrent,
    addFiles,
    // A compiled install may be run but not edited; the Code tab asks before it
    // offers a save action. Ordinary widgets are editable.
    readOnly: computed(() => false)
  }))
}))

// The shared reading head. The panel re-reads its record when it moves, so the Code
// tab follows a rail click made over in the Chat tab.
const pickedId = ref<string | null>(null)
vi.mock('~/composables/widgets/useWidgetVersionPick', () => ({
  useWidgetVersionPick: vi.fn(() => ({
    picks: ref({}),
    get: () => (pickedId.value ? { versionId: pickedId.value } : null),
    pickedId: () => pickedId.value,
    pick: vi.fn(),
    markAnswered: vi.fn(),
    clear: vi.fn()
  }))
}))

const ensureLoaded = vi.fn()
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({ ensureLoaded, providerInfo: vi.fn(() => []) }))
}))

vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: vi.fn(() => ({ mode: ref('private') }))
}))

// The picked own-key model has its key here, so no AI gate covers the chat.
vi.mock('~/composables/codegen/useBuilderProvider', () => ({
  useBuilderProvider: vi.fn(() => ({ privateReady: ref(true) }))
}))

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({ isAuthenticated: ref(false) }))
}))

vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: vi.fn(() => ({ openAuth: vi.fn() }))
}))

// PARTIAL: app/plugins/notify.client.ts imports registerNotifySink from the same module
// at app init, so a bare factory would break every mount in this file.
const notify = vi.fn()
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: (n: unknown) => notify(n)
}))

// Stub the heavy / DB-driven children so the panel renders deterministically. The
// chat stub re-emits `rename` on click so we can assert PromptPanel bubbles it up.
const stubs = {
  CodeBlock: true,
  CodeEditor: true,
  // The Code tab reads files off disk; the panel owns the commit. The stub fires the
  // emit so the wiring can be asserted without a real file picker.
  CodeTab: {
    name: 'CodeTab',
    props: ['modelValue', 'activeVersion', 'isModified', 'widgetTitle', 'uploading'],
    emits: ['upload'],
    template: '<button class="code-upload" :data-title="widgetTitle" :data-uploading="uploading"'
      + ' @click="$emit(\'upload\', [{ name: \'lib/color.js\', text: \'export const red = 1\' }])">up</button>'
  },
  WidgetsDocsTab: {
    props: ['files', 'widgetId'],
    template: '<div class="docs-stub" :data-widget="widgetId" :data-paths="(files || []).map(f => f.path).join(\',\')">docs</div>'
  },
  LinksTab: true,
  WidgetsVersionHistory: true,
  WidgetsPromptChat: {
    template: '<button class="chat-stub" @click="$emit(\'rename\', \'BTC Candles\')">chat</button>',
    emits: ['rename']
  },
  // The Logs tab body is now LogsTab (list vs Terminal mode); the panel only
  // cares that `clear` still bubbles out of it.
  WidgetsLogsTab: { template: '<button class="log-clear" @click="$emit(\'clear\')">clear</button>' },
  // The Stats tab boots its own live-preview Runtime + reads IndexedDB history —
  // none of that is under test here, only that the panel routes to it.
  WidgetsStatsTab: { template: '<div class="stats-stub">stats</div>' },
  // Backend / Data. Stubbed to their contract with the panel: which tree they are
  // handed (the ACTIVE one), which lineage, and whether the record carries an API spec.
  WidgetsBackendTab: {
    props: ['widgetId', 'widgetTitle', 'files', 'loading', 'hasApiSpec', 'lineageId', 'activeVersionId', 'installed'],
    template: '<div class="backend-stub" :data-lineage="lineageId" :data-active="activeVersionId" :data-spec="String(!!hasApiSpec)" :data-loading="String(!!loading)" :data-paths="(files || []).map(f => f.path).join(\',\')">backend</div>'
  },
  WidgetsDataTab: {
    props: ['widgetId', 'files', 'lineageId', 'loading', 'apiSpec'],
    template: '<div class="data-stub" :data-spec="String(!!apiSpec)" :data-paths="(files || []).map(f => f.path).join(\',\')">data</div>'
  },
  WidgetsRuntime: { template: '<div class="preview-stub">runtime</div>' },
  WidgetsAiGateBanner: { template: '<div class="ai-gate-banner">gate</div>' },
  // One commit rail, owned by the panel so Chat / Wires / Code share the same
  // instance. Stubbed so the assertions are about what the PANEL hands it and
  // what it does with a click — the rail's own drawing is covered in
  // VersionRail.test.ts.
  WidgetsVersionRail: {
    props: ['history', 'ancestry', 'lineage', 'activeVersionId', 'selectedVersionId', 'jumpableIds'],
    emits: ['select', 'jump'],
    template: '<div class="rail-stub" :data-active="activeVersionId" :data-selected="selectedVersionId" :data-count="history.length" :data-jumpable="(jumpableIds || []).length">'
      + '<button class="rail-pick" @click="$emit(\'select\', \'v9\')">v9</button>'
      + '<button class="rail-same" @click="$emit(\'select\', selectedVersionId)">same</button>'
      + '</div>',
  },
  // The discard guard, so the confirm can be answered without reaching into a portal.
  UiConfirmModal: {
    props: ['open'],
    emits: ['confirm', 'update:open'],
    template: '<div v-if="open" class="discard-modal"><button class="discard-yes" @click="$emit(\'confirm\')">discard</button></div>'
  }
}

function panelTab(wrapper: Awaited<ReturnType<typeof mount>>, label: string) {
  const byLabel = wrapper.findAll(`button[aria-label="${label}"]`).filter(
    b => !b.element.closest('[aria-hidden="true"]')
  )
  if (byLabel.length > 0) return byLabel[0]!

  const byText = wrapper.findAll('button').filter(
    b => !b.element.closest('[aria-hidden="true"]') && new RegExp(`^\\s*${label}\\s*$`, 'i').test(b.text())
  )
  if (byText.length > 0) return byText[0]!

  throw new Error(`tab button "${label}" not found`)
}

async function selectTab(wrapper: Awaited<ReturnType<typeof mount>>, value: 'prompt' | 'code' | 'docs' | 'logs' | 'links' | 'stats' | 'backend' | 'data') {
  const tabs = wrapper.findComponent({ name: 'UiSegmentedControl' })
  if (tabs.exists()) {
    await tabs.vm.$emit('update:modelValue', value)
    await wrapper.vm.$nextTick()
    return
  }
  const label = value.charAt(0).toUpperCase() + value.slice(1)
  await panelTab(wrapper, label).trigger('click')
}

beforeEach(() => {
  record.value = null
  activeVersion.value = null
  selectedVersion.value = null
  latestVersion.value = null
  pickedId.value = null
  vi.clearAllMocks()
  isModified.mockReturnValue(false)
})

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(WidgetPromptPanel, {
    props: { widgetId: 'w1', widgetTitle: 'Widget 1', logs: [], ...props },
    global: { stubs }
  })
}

describe('WidgetPromptPanel', () => {
  it('refreshes the version state and loads connections on mount', async () => {
    await mount()
    expect(refresh).toHaveBeenCalled()
    expect(ensureLoaded).toHaveBeenCalled()
  })

  it('re-reads the record when a build lands, so the live preview leaves the old version', async () => {
    await mount()
    const before = refresh.mock.calls.length
    useWidgetGeneration('w1').revision.value++
    await nextTick()
    expect(refresh.mock.calls.length).toBeGreaterThan(before)
  })

  it('shows the chat in the Prompt tab by default', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.chat-stub').exists()).toBe(true)
  })

  it('draws a fully rounded accent track around the tab strip', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.widget-editor-tabs').exists()).toBe(true)
  })

  // The widget box's footer carries the same tabs (and "Show widget") pinned under the
  // panel while it is open — the strip at the top would show every one of them twice.
  it('drops its tab strip while the box footer carries the tabs', async () => {
    const wrapper = await mount({ footerTabs: true })
    expect(wrapper.find('.widget-editor-tabs').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'UiSegmentedControl' }).exists()).toBe(false)
    // The body is untouched: the chat still renders.
    expect(wrapper.find('.chat-stub').exists()).toBe(true)
  })

  it('rounds the editor tab chips', async () => {
    const wrapper = await mount()
    expect(wrapper.findComponent({ name: 'UiSegmentedControl' }).props('pill')).toBe(true)
  })

  it('re-emits the chat\'s rename event (auto-title on first build)', async () => {
    const wrapper = await mount()
    await wrapper.find('.chat-stub').trigger('click')
    expect(wrapper.emitted('rename')?.[0]).toEqual(['BTC Candles'])
  })

  it('switching to the Code tab swaps the chat body for the Code tab', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.chat-stub').exists()).toBe(true)
    await selectTab(wrapper, 'code')
    // Chat is gone once the Code tab is active.
    expect(wrapper.find('.chat-stub').exists()).toBe(false)
  })

  // ---- One reading head, three tabs -----------------------------------------
  // The Chat rail's pick is shared state, so the Code and Wires tabs must render the
  // version it names — not the one the widget happens to be running. Before this they
  // each resolved "the current version" from their own copy of the record, so clicking
  // v4 in the chat left the Code tab on v9 and the Wires tab on nothing at all.
  it('renders the SELECTED version in the Code tab, not the running one', async () => {
    activeVersion.value = { id: 'v9', prompt: 'latest', code: 'export function render(){ /* v9 */ }', createdAt: 9 }
    latestVersion.value = activeVersion.value
    selectedVersion.value = { id: 'v4', prompt: 'older', code: 'export function render(){ /* v4 */ }', createdAt: 4 }
    const wrapper = await mount()
    await selectTab(wrapper, 'code')

    const code = wrapper.findComponent({ name: 'CodeTab' })
    expect(code.exists()).toBe(true)
    expect((code.props('activeVersion') as { id: string }).id).toBe('v4')
  })

  it('hands the Wires tab the SELECTED version\'s source to scan', async () => {
    activeVersion.value = { id: 'v9', prompt: 'latest', code: 'ctx.data.history({ provider: "binance" })', createdAt: 9 }
    latestVersion.value = activeVersion.value
    selectedVersion.value = { id: 'v4', prompt: 'older', code: 'ctx.data.http({ url: "https://api.frankfurter.app/latest" })', createdAt: 4 }
    const wrapper = await mount()
    await selectTab(wrapper, 'links')

    const links = wrapper.findComponent({ name: 'LinksTab' })
    expect(links.exists()).toBe(true)
    expect(links.props('versionCode')).toContain('api.frankfurter.app')
  })

  // Reading an older commit changes what EVERY tab below means, so it is said out
  // loud — and the way back is on the same line.
  it('flags an older selection and offers the way back to latest', async () => {
    activeVersion.value = { id: 'v9', prompt: 'latest', code: 'x', createdAt: 9 }
    latestVersion.value = activeVersion.value
    selectedVersion.value = { id: 'v4', prompt: 'older', code: 'y', createdAt: 4 }
    record.value = { widgetId: 'w1', activeVersionId: 'v9', versions: [selectedVersion.value, activeVersion.value] }
    const wrapper = await mount()

    const note = wrapper.find('.version-note')
    expect(note.exists()).toBe(true)
    await note.find('button').trigger('click')
    expect(select).toHaveBeenCalledWith(null)
  })

  it('says nothing when the selection IS the latest build', async () => {
    activeVersion.value = { id: 'v9', prompt: 'latest', code: 'x', createdAt: 9 }
    latestVersion.value = activeVersion.value
    const wrapper = await mount()
    expect(wrapper.find('.version-note').exists()).toBe(false)
  })

  // The panel's record is a per-instance copy: a pick naming a version this copy
  // predates would fall back to the running one and the Code tab would never move.
  it('re-reads the record when the shared reading head moves', async () => {
    await mount()
    refresh.mockClear()
    pickedId.value = 'v4'
    await nextTick()
    expect(refresh).toHaveBeenCalled()
  })

  // ---- The commit rail, beside Chat / Wires / Code --------------------------
  // One instance, outside the tab transition. Switching those tabs must not tear
  // the timeline down. Logs is the only editor tab that hides it.
  function withHistory() {
    activeVersion.value = { id: 'v9', prompt: 'latest', code: 'x', createdAt: 9 }
    latestVersion.value = activeVersion.value
    selectedVersion.value = { id: 'v4', prompt: 'older', code: 'y', createdAt: 4 }
    record.value = {
      widgetId: 'w1',
      activeVersionId: 'v9',
      versions: [selectedVersion.value, activeVersion.value],
      ancestry: [{ createdAt: 1, origin: 'ai' }]
    }
  }

  it('draws the commit rail on Chat, marking running vs. reading', async () => {
    withHistory()
    const wrapper = await mount()

    const rail = wrapper.find('.rail-stub')
    expect(rail.exists()).toBe(true)
    expect(rail.attributes('data-active')).toBe('v9')
    expect(rail.attributes('data-selected')).toBe('v4')
    expect(rail.attributes('data-count')).toBe('2')
  })

  it('keeps the same rail mounted across Chat, Wires and Code', async () => {
    withHistory()
    const wrapper = await mount()
    const railEl = wrapper.find('.rail-stub').element

    await selectTab(wrapper, 'code')
    expect(wrapper.find('.rail-stub').element).toBe(railEl)

    await selectTab(wrapper, 'links')
    expect(wrapper.find('.rail-stub').element).toBe(railEl)

    await selectTab(wrapper, 'prompt')
    expect(wrapper.find('.rail-stub').element).toBe(railEl)
  })

  it('hides the rail on the Logs and Stats tabs without dropping it', async () => {
    withHistory()
    const wrapper = await mount()
    const railEl = wrapper.find('.rail-stub').element

    await selectTab(wrapper, 'logs')
    const hidden = wrapper.find('.rail-stub')
    expect(hidden.exists()).toBe(true)
    expect((hidden.element as HTMLElement).style.display).toBe('none')

    // Stats measures the RUNNING widget — a version reading head has no meaning there.
    await selectTab(wrapper, 'stats')
    expect((wrapper.find('.rail-stub').element as HTMLElement).style.display).toBe('none')

    await selectTab(wrapper, 'code')
    expect(wrapper.find('.rail-stub').element).toBe(railEl)
    expect((wrapper.find('.rail-stub').element as HTMLElement).style.display).not.toBe('none')
  })

  it('routes the Stats tab to its body', async () => {
    withHistory()
    const wrapper = await mount()
    await selectTab(wrapper, 'stats')
    expect(wrapper.find('.stats-stub').exists()).toBe(true)
    expect(wrapper.find('.log-clear').exists()).toBe(false)
  })

  // No transcript beside these tabs, so a node has nowhere to jump to: every click
  // moves the reading head instead.
  it('offers no jump targets outside the chat', async () => {
    withHistory()
    const wrapper = await mount()
    await selectTab(wrapper, 'code')
    expect(wrapper.find('.rail-stub').attributes('data-jumpable')).toBe('0')
  })

  it('moves the reading head when a node is clicked there', async () => {
    withHistory()
    const wrapper = await mount()
    await selectTab(wrapper, 'links')
    await wrapper.find('.rail-pick').trigger('click')
    expect(select).toHaveBeenCalledWith('v9')
  })

  it('ignores a click on the version already being read', async () => {
    withHistory()
    const wrapper = await mount()
    await selectTab(wrapper, 'code')
    await wrapper.find('.rail-same').trigger('click')
    expect(select).not.toHaveBeenCalled()
  })

  it('draws no rail before the first build', async () => {
    const wrapper = await mount()
    await selectTab(wrapper, 'code')
    expect(wrapper.find('.rail-stub').exists()).toBe(false)
  })

  // Landing on another commit reloads the editor onto it. Unsaved source is the one
  // thing on this panel that exists nowhere else, so it is never dropped in silence.
  it('asks before a rail click throws away unsaved edits in the Code tab', async () => {
    withHistory()
    isModified.mockReturnValue(true)
    const wrapper = await mount()
    await selectTab(wrapper, 'code')
    await wrapper.find('.rail-pick').trigger('click')

    expect(select).not.toHaveBeenCalled()
    expect(wrapper.find('.discard-modal').exists()).toBe(true)

    await wrapper.find('.discard-yes').trigger('click')
    expect(select).toHaveBeenCalledWith('v9')
  })

  it('does not ask from the Wires tab — there is no draft to lose there', async () => {
    withHistory()
    isModified.mockReturnValue(true)
    const wrapper = await mount()
    await selectTab(wrapper, 'links')
    await wrapper.find('.rail-pick').trigger('click')

    expect(wrapper.find('.discard-modal').exists()).toBe(false)
    expect(select).toHaveBeenCalledWith('v9')
  })

  it('switching to the Logs tab renders the log panel and bubbles clear as clearLogs', async () => {
    // Logs (like Links) only appears once the widget has generated code.
    activeVersion.value = { id: 'v1', prompt: 'p', code: 'export function render(){}', createdAt: 0 }
    const wrapper = await mount()
    await selectTab(wrapper, 'logs')

    const clear = wrapper.find('.log-clear')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect(wrapper.emitted('clearLogs')).toBeTruthy()
  })

  // ---- Docs tab -------------------------------------------------------------

  describe('Docs tab', () => {
    it('is offered for every widget, before Code, and renders the docs body', async () => {
      const wrapper = await mount()
      await selectTab(wrapper, 'docs')
      expect(wrapper.find('.docs-stub').exists()).toBe(true)
      expect(wrapper.find('.chat-stub').exists()).toBe(false)

      const items = wrapper.findComponent({ name: 'UiSegmentedControl' }).props('items') as { value: string }[]
      const values = items.map((i) => i.value)
      expect(values).toContain('docs')
      expect(values.indexOf('docs')).toBeLessThan(values.indexOf('code'))
    })

    it('hands it the SELECTED version\'s whole tree, not the editor draft', async () => {
      activeVersion.value = { id: 'v1', prompt: 'p', code: 'running', createdAt: 1 }
      selectedVersion.value = {
        id: 'v2',
        prompt: 'p',
        code: 'entry',
        createdAt: 2,
        files: [{ path: 'index.js', code: 'entry' }, { path: 'README.md', code: '# Doc' }]
      }
      const wrapper = await mount()
      await selectTab(wrapper, 'docs')
      expect(wrapper.find('.docs-stub').attributes('data-widget')).toBe('w1')
      expect(wrapper.find('.docs-stub').attributes('data-paths')).toBe('index.js,README.md')
    })

    it('keeps the commit rail beside it — docs belong to a build like code does', async () => {
      record.value = { versions: [{ id: 'v1', prompt: 'p', code: 'c', createdAt: 1 }], activeVersionId: 'v1' }
      activeVersion.value = record.value.versions[0]
      const wrapper = await mount()
      await selectTab(wrapper, 'docs')
      expect(wrapper.find('.rail-stub').isVisible()).toBe(true)
    })
  })

  // ---- Uploading files into the repo ----------------------------------------

  describe('file upload', () => {
    it('commits the picked files and reloads the running widget', async () => {
      const wrapper = await mount()
      await selectTab(wrapper, 'code')
      await wrapper.find('.code-upload').trigger('click')
      await nextTick()

      expect(addFiles).toHaveBeenCalledWith([{ name: 'lib/color.js', text: 'export const red = 1' }])
      // `savedVersion` is what makes the host reload + snapshot the widget: an upload
      // that left the old build running against the new files would be a silent lie.
      expect(wrapper.emitted('generated')?.[0]).toEqual([{ savedVersion: true }])
      expect(refresh).toHaveBeenCalled()
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
    })

    it('reports a refusal and commits nothing', async () => {
      addFiles.mockResolvedValueOnce({
        savedVersion: false, files: [], error: 'That would give the widget 40 files (limit 32).',
        added: [], replaced: [], rejected: []
      })
      const wrapper = await mount()
      await selectTab(wrapper, 'code')
      await wrapper.find('.code-upload').trigger('click')
      await nextTick()

      expect(wrapper.emitted('generated')).toBeFalsy()
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        level: 'error',
        description: 'That would give the widget 40 files (limit 32).'
      }))
    })

    it('passes the widget title down so the download can be named', async () => {
      const wrapper = await mount()
      await selectTab(wrapper, 'code')
      expect(wrapper.find('.code-upload').attributes('data-title')).toBe('Widget 1')
    })
  })
})

// ---- App widgets: Backend / Data tabs ---------------------------------------
// A tree carrying app.json + backend/index.js is an APP widget. Only then do the
// Backend and Data tabs exist — and they read the ACTIVE version (what deploys), not
// the rail's reading head. Backend exists for EVERY code widget (a browser-only one keeps
// its Public API there); there is no separate API tab any more.
describe('WidgetPromptPanel app tabs', () => {
  const APP_FILES = [
    { path: 'index.js', code: 'export function render(){}' },
    { path: 'app.json', code: JSON.stringify({ version: 1, slug: 'desk', name: 'Desk' }) },
    { path: 'backend/index.js', code: 'export default {}' }
  ]

  function tabValues(wrapper: Awaited<ReturnType<typeof mount>>): string[] {
    const items = wrapper.findComponent({ name: 'UiSegmentedControl' }).props('items') as { value: string }[]
    return items.map((i) => i.value)
  }

  it('an ordinary widget gets Backend (its Public API lives there) but no Data', async () => {
    activeVersion.value = { id: 'v1', prompt: 'p', code: 'export function render(){}', createdAt: 1 }
    record.value = { id: 'w1', versions: [activeVersion.value], activeVersionId: 'v1' }
    const wrapper = await mount()
    const values = tabValues(wrapper)
    // Agents now sits between Wires and Backend, for every code widget.
    expect(values.indexOf('agents')).toBe(values.indexOf('links') + 1)
    expect(values.indexOf('backend')).toBe(values.indexOf('agents') + 1)
    expect(values).not.toContain('data')
    expect(values).not.toContain('api')
  })

  it('shows Backend / Data for an app tree, and no API tab', async () => {
    activeVersion.value = { id: 'v1', prompt: 'p', code: APP_FILES[0]!.code, files: APP_FILES, createdAt: 1 }
    record.value = { id: 'w1', versions: [activeVersion.value], activeVersionId: 'v1', lineage: { id: 'lin-1', createdAt: 1 } }
    const wrapper = await mount()
    const values = tabValues(wrapper)
    // Wires then Agents between Code and Backend (the footer's order), Data right after Backend.
    expect(values.indexOf('links')).toBe(values.indexOf('code') + 1)
    expect(values.indexOf('agents')).toBe(values.indexOf('links') + 1)
    expect(values.indexOf('backend')).toBe(values.indexOf('agents') + 1)
    expect(values.indexOf('data')).toBe(values.indexOf('backend') + 1)
    expect(values).not.toContain('api')
  })

  it('a widget without a backend gets Data once its Public API stores records', async () => {
    activeVersion.value = { id: 'v1', prompt: 'p', code: 'export function render(){}', createdAt: 1 }
    const spec = {
      version: 1,
      controllers: [{ name: 'list', endpoints: [{ name: 'join', method: 'POST', auth: 'public', steps: [{ op: 'records.put', as: 'r', collection: 'waitlist', data: {} }] }] }]
    }
    // A spec with no records steps stores nothing: no Data tab. (Checked first: a selected
    // tab is deliberately kept in the strip.)
    record.value = { id: 'w1', versions: [activeVersion.value], activeVersionId: 'v1', api: { version: 1, controllers: [] } }
    const plain = await mount()
    expect(tabValues(plain)).not.toContain('data')

    record.value = { id: 'w1', versions: [activeVersion.value], activeVersionId: 'v1', api: spec }
    const wrapper = await mount()
    const values = tabValues(wrapper)
    expect(values.indexOf('data')).toBe(values.indexOf('backend') + 1)
    await selectTab(wrapper, 'data')
    expect(wrapper.get('.data-stub').attributes('data-spec')).toBe('true')
  })

  it('tells the Backend tab when the record carries a declarative spec', async () => {
    activeVersion.value = { id: 'v1', prompt: 'p', code: APP_FILES[0]!.code, files: APP_FILES, createdAt: 1 }
    record.value = { id: 'w1', versions: [activeVersion.value], activeVersionId: 'v1', api: { version: 1, controllers: [] } }
    const wrapper = await mount()
    expect(tabValues(wrapper)).not.toContain('api')
    await selectTab(wrapper, 'backend')
    const stub = wrapper.get('.backend-stub')
    expect(stub.attributes('data-spec')).toBe('true')
    expect(stub.attributes('data-loading')).toBe('false')
  })

  it('the Backend tab reads the ACTIVE tree even while the rail points at an older commit, and hides the rail', async () => {
    activeVersion.value = { id: 'v9', prompt: 'latest', code: APP_FILES[0]!.code, files: APP_FILES, createdAt: 9 }
    latestVersion.value = activeVersion.value
    selectedVersion.value = { id: 'v4', prompt: 'older', code: 'export function render(){ /* v4 */ }', createdAt: 4 }
    record.value = { id: 'w1', versions: [selectedVersion.value, activeVersion.value], activeVersionId: 'v9', lineage: { id: 'lin-1', createdAt: 1 } }
    const wrapper = await mount()
    await selectTab(wrapper, 'backend')
    const stub = wrapper.find('.backend-stub')
    expect(stub.exists()).toBe(true)
    expect(stub.attributes('data-paths')).toBe('index.js,app.json,backend/index.js')
    expect(stub.attributes('data-lineage')).toBe('lin-1')
    expect(stub.attributes('data-active')).toBe('v9')
    expect((wrapper.find('.rail-stub').element as HTMLElement).style.display).toBe('none')

    await selectTab(wrapper, 'data')
    expect(wrapper.find('.data-stub').attributes('data-paths')).toBe('index.js,app.json,backend/index.js')
    expect((wrapper.find('.rail-stub').element as HTMLElement).style.display).toBe('none')
  })
})

describe('WidgetPromptPanel live preview', () => {
  // happy-dom has no layout, so drive the panel's ResizeObserver by hand.
  function withWidth(width: number) {
    const cbs: ResizeObserverCallback[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(c: ResizeObserverCallback) { cbs.push(c) }
      observe() {}
      disconnect() {}
    })
    return () => cbs.forEach(cb => cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver))
  }

  it('shows the preview beside the chat when the panel is wide', async () => {
    activeVersion.value = { id: 'v9', prompt: 'p', code: 'x', createdAt: 9 }
    const fire = withWidth(1200)
    const wrapper = await mount()
    await selectTab(wrapper, 'prompt') // tab state is shared across tests
    fire()
    await nextTick()
    expect(wrapper.find('.preview-stub').exists()).toBe(true)
  })

  it('flags the widget as previewing, so a landing build stays in the chat', async () => {
    activeVersion.value = { id: 'v9', prompt: 'p', code: 'x', createdAt: 9 }
    const fire = withWidth(1200)
    const wrapper = await mount()
    await selectTab(wrapper, 'prompt')
    fire()
    await nextTick()
    const { useWidgetEditorTab } = await import('~/composables/widgets/useWidgetEditorTab')
    expect(useWidgetEditorTab().isPreviewing('w1')).toBe(true)
    wrapper.unmount()
    expect(useWidgetEditorTab().isPreviewing('w1')).toBe(false)
  })

  it('hides it when narrow', async () => {
    activeVersion.value = { id: 'v9', prompt: 'p', code: 'x', createdAt: 9 }
    const fire = withWidth(600)
    const wrapper = await mount()
    await selectTab(wrapper, 'prompt') // tab state is shared across tests
    fire()
    await nextTick()
    expect(wrapper.find('.preview-stub').exists()).toBe(false)
  })

  it('hides it off the prompt tab even when wide', async () => {
    activeVersion.value = { id: 'v9', prompt: 'p', code: 'x', createdAt: 9 }
    const fire = withWidth(1200)
    const wrapper = await mount()
    fire()
    await selectTab(wrapper, 'code')
    expect(wrapper.find('.preview-stub').exists()).toBe(false)
  })
})
