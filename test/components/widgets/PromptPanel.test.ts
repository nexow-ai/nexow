import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetPromptPanel from '~/components/widgets/PromptPanel.vue'

// The prompt tab is now the agentic chat (WidgetsPromptChat, stubbed here). This
// suite covers PromptPanel's OWN responsibilities: mounting side effects, tab
// switching (Prompt / Code / Logs / Links), and re-emitting the chat's `rename`.
// The build/generate/auto-name flow moved into the chat and is tested in
// PromptChat.test.ts.

// --- Controlled version state (backs the Code tab + tab-visibility gate) -------
const record = ref<any>(null)
const activeVersion = ref<any>(null)
const isModified = vi.fn(() => false)
const refresh = vi.fn(async () => '')
const saveCode = vi.fn(async () => ({ savedVersion: true }))
const updateCurrent = vi.fn(async () => ({ savedVersion: true }))

vi.mock('~/composables/widgets/useWidgetVersions', () => ({
  useWidgetVersions: vi.fn(() => ({
    record,
    activeVersion: computed(() => activeVersion.value),
    isModified,
    refresh,
    saveCode,
    updateCurrent,
    // A compiled install may be run but not edited; the Code tab asks before it
    // offers a save action. Ordinary widgets are editable.
    readOnly: computed(() => false)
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
