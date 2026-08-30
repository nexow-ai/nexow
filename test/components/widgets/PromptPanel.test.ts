import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetPromptPanel from '~/components/widgets/PromptPanel.vue'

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
const select = vi.fn()

vi.mock('~/composables/widgets/useWidgetVersions', () => ({
  useWidgetVersions: vi.fn(() => ({
    record,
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
    isModified,
    refresh,
    saveCode,
    updateCurrent,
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
  useApiKey: vi.fn(() => ({
    mode: ref('private'),
    hasKey: ref(true),
    setMode: vi.fn()
  }))
}))

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({ isAuthenticated: ref(false) }))
}))

vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: vi.fn(() => ({ openAuth: vi.fn() }))
}))

// Stub the heavy / DB-driven children so the panel renders deterministically. The
// chat stub re-emits `rename` on click so we can assert PromptPanel bubbles it up.
const stubs = {
  CodeBlock: true,
  CodeEditor: true,
  CodeTab: true,
  LinksTab: true,
  WidgetsVersionHistory: true,
  WidgetsPromptChat: {
    template: '<button class="chat-stub" @click="$emit(\'rename\', \'BTC Candles\')">chat</button>',
    emits: ['rename']
  },
  // The Logs tab body is now LogsTab (list vs Terminal mode); the panel only
  // cares that `clear` still bubbles out of it.
  WidgetsLogsTab: { template: '<button class="log-clear" @click="$emit(\'clear\')">clear</button>' },
  WidgetsAiGateBanner: { template: '<div class="ai-gate-banner">gate</div>' }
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

async function selectTab(wrapper: Awaited<ReturnType<typeof mount>>, value: 'prompt' | 'code' | 'logs' | 'links') {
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

  it('shows the chat in the Prompt tab by default', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.chat-stub').exists()).toBe(true)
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
})
