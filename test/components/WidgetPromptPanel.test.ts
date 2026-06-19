import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetPromptPanel from '~/components/WidgetPromptPanel.vue'

// --- Controlled version state -------------------------------------------------
// The panel destructures { record, activeVersion, history } (reactive) and calls
// the action methods on the composable object. We hand it a fully controlled
// stand-in so we can assert which actions fire without touching IndexedDB.
const record = ref<any>(null)
const activeVersion = ref<any>(null)
const history = ref<any[]>([])
const refresh = vi.fn(async () => '')
const generate = vi.fn(async () => ({ savedVersion: true }))
const restore = vi.fn(async () => {})
const saveCode = vi.fn(async () => ({ savedVersion: true }))
const updateCurrent = vi.fn(async () => ({ savedVersion: true }))
const isModified = vi.fn(() => false)

vi.mock('~/composables/useWidgetVersions', () => ({
  useWidgetVersions: vi.fn(() => ({
    record,
    activeVersion: computed(() => activeVersion.value),
    history: computed(() => history.value),
    isModified,
    refresh,
    generate,
    restore,
    saveCode,
    updateCurrent
  }))
}))

// AI streaming state — the panel reads generating/streamedCode/error for the
// live-preview branch; the actual generation goes through useWidgetVersions.
const generating = ref(false)
const streamedCode = ref('')
const error = ref<string | null>(null)
vi.mock('~/composables/useWidgetAI', () => ({
  useWidgetAI: vi.fn(() => ({ generating, streamedCode, error, generate: vi.fn() }))
}))

const ensureLoaded = vi.fn()
vi.mock('~/composables/useConnectors', () => ({
  useConnectors: vi.fn(() => ({ ensureLoaded, providerInfo: vi.fn(() => []) }))
}))

// Stub the heavy / DB-driven children so the panel renders deterministically.
const stubs = {
  CodeBlock: true,
  CodeEditor: true,
  CodeTab: true,
  VersionHistory: true,
  WidgetLogPanel: { template: '<button class="log-clear" @click="$emit(\'clear\')">clear</button>' }
}

beforeEach(() => {
  record.value = null
  activeVersion.value = null
  history.value = []
  generating.value = false
  streamedCode.value = ''
  error.value = null
  vi.clearAllMocks()
  isModified.mockReturnValue(false)
})

async function mount() {
  return mountSuspended(WidgetPromptPanel, {
    props: { widgetId: 'w1', logs: [] },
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

  it('switching to the Logs tab renders the log panel and bubbles clear as clearLogs', async () => {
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
