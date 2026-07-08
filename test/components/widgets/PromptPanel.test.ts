import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetPromptPanel from '~/components/widgets/PromptPanel.vue'

// --- Controlled version state -------------------------------------------------
// The panel destructures { record, activeVersion, history } (reactive) and calls
// the action methods on the composable object. We hand it a fully controlled
// stand-in so we can assert which actions fire without touching IndexedDB.
const record = ref<any>(null)
const activeVersion = ref<any>(null)
const isFirstPrompt = ref(false)
const history = ref<any[]>([])
const refresh = vi.fn(async () => '')
const generate = vi.fn(async () => ({ savedVersion: true }))
const generateTitle = vi.fn(async () => 'BTC Candles')
const restore = vi.fn(async () => {})
const saveCode = vi.fn(async () => ({ savedVersion: true }))
const updateCurrent = vi.fn(async () => ({ savedVersion: true }))
const isModified = vi.fn(() => false)

// AI streaming state — the panel reads generating/streamedCode/error through
// useWidgetVersions (which re-exposes them); the live-preview branch keys off them.
const generating = ref(false)
const streamedCode = ref('')
const error = ref<string | null>(null)

vi.mock('~/composables/widgets/useWidgetVersions', () => ({
  useWidgetVersions: vi.fn(() => ({
    record,
    activeVersion: computed(() => activeVersion.value),
    isFirstPrompt: computed(() => isFirstPrompt.value),
    history: computed(() => history.value),
    generating,
    streamedCode,
    error,
    isModified,
    refresh,
    generate,
    generateTitle,
    restore,
    saveCode,
    updateCurrent
  }))
}))

vi.mock('~/composables/codegen/useWidgetAI', () => ({
  useWidgetAI: vi.fn(() => ({ generating, streamedCode, error, generate: vi.fn() }))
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

// Stub the heavy / DB-driven children so the panel renders deterministically.
const stubs = {
  CodeBlock: true,
  CodeEditor: true,
  CodeTab: true,
  WidgetsVersionHistory: true,
  WidgetsLogPanel: { template: '<button class="log-clear" @click="$emit(\'clear\')">clear</button>' }
}

beforeEach(() => {
  record.value = null
  activeVersion.value = null
  isFirstPrompt.value = false
  history.value = []
  generating.value = false
  streamedCode.value = ''
  error.value = null
  vi.clearAllMocks()
  generateTitle.mockResolvedValue('BTC Candles')
  isModified.mockReturnValue(false)
})

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(WidgetPromptPanel, {
    props: { widgetId: 'w1', widgetTitle: 'Widget 1', logs: [], ...props },
    global: { stubs }
  })
}

describe('WidgetPromptPanel', () => {
  it('refreshes the version state and loads connectors on mount', async () => {
    await mount()
    expect(refresh).toHaveBeenCalled()
    expect(ensureLoaded).toHaveBeenCalled()
  })

  it('shows the Prompt tab by default with a prompt textarea', async () => {
    const wrapper = await mount()
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('typing a prompt and clicking Generate calls versions.generate with the text', async () => {
    const wrapper = await mount()
    await wrapper.find('textarea').setValue('btc candlestick chart')
    // The Generate button is the only one in the prompt action row with a label.
    const genBtn = wrapper.findAll('button').find((b) => /generate/i.test(b.text()))
    expect(genBtn).toBeTruthy()
    await genBtn!.trigger('click')
    expect(generate).toHaveBeenCalledWith('btc candlestick chart')
  })

  it('auto-names on the first prompt when the title is still the default, before generating', async () => {
    isFirstPrompt.value = true
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await wrapper.find('textarea').setValue('btc candlestick chart')
    const genBtn = wrapper.findAll('button').find((b) => /generate/i.test(b.text()))
    await genBtn!.trigger('click')
    await new Promise((r) => setTimeout(r))

    expect(generateTitle).toHaveBeenCalledWith('btc candlestick chart')
    expect(wrapper.emitted('rename')?.[0]).toEqual(['BTC Candles'])
    expect(generate).toHaveBeenCalledWith('btc candlestick chart')
  })

  it('does not auto-name when the widget already has a custom title', async () => {
    isFirstPrompt.value = true
    const wrapper = await mount({ widgetTitle: 'My Custom Name' })
    await wrapper.find('textarea').setValue('btc candlestick chart')
    const genBtn = wrapper.findAll('button').find((b) => /generate/i.test(b.text()))
    await genBtn!.trigger('click')
    await new Promise((r) => setTimeout(r))

    expect(generateTitle).not.toHaveBeenCalled()
    expect(wrapper.emitted('rename')).toBeFalsy()
    expect(generate).toHaveBeenCalledWith('btc candlestick chart')
  })

  it('does not auto-name on later prompts even with a default title', async () => {
    isFirstPrompt.value = false
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await wrapper.find('textarea').setValue('add a moving average')
    const genBtn = wrapper.findAll('button').find((b) => /generate/i.test(b.text()))
    await genBtn!.trigger('click')
    await new Promise((r) => setTimeout(r))

    expect(generateTitle).not.toHaveBeenCalled()
    expect(wrapper.emitted('rename')).toBeFalsy()
  })

  it('switching to the Logs tab renders the log panel and bubbles clear as clearLogs', async () => {
    // Logs (like Links) only appears once the widget has generated code.
    activeVersion.value = { id: 'v1', prompt: 'p', code: 'export function render(){}', createdAt: 0 }
    const wrapper = await mount()
    // Click the dedicated Logs button (carries the error chip, rendered outside
    // the SegmentedControl).
    const logsBtn = wrapper.findAll('button').find((b) => /^\s*logs\s*$/i.test(b.text()))
    expect(logsBtn).toBeTruthy()
    await logsBtn!.trigger('click')

    const clear = wrapper.find('.log-clear')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect(wrapper.emitted('clearLogs')).toBeTruthy()
  })

  it('switching to the Code tab swaps the prompt body for the Code tab', async () => {
    const wrapper = await mount()
    expect(wrapper.find('textarea').exists()).toBe(true)
    const codeBtn = wrapper.findAll('button').find((b) => /^\s*code\s*$/i.test(b.text()))
    expect(codeBtn).toBeTruthy()
    await codeBtn!.trigger('click')
    // Prompt textarea is gone once the Code tab is active.
    expect(wrapper.find('textarea').exists()).toBe(false)
  })
})
