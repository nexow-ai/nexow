import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsPromptChat from '~/components/widgets/PromptChat.vue'

// PromptChat owns the auto-title-on-first-message flow (moved out of PromptPanel):
// on the widget's very first chat message, if it still carries its default "Widget N"
// name, derive a title and emit `rename` BEFORE sending. The turn loop itself lives
// in useWidgetChat, which is mocked here to a controlled stand-in.

const messages = ref<any[]>([])
const sending = ref(false)
const backgroundBuilding = ref(false)
const error = ref<string | null>(null)
const history = ref<any[]>([])
const record = ref<any>(null)
const isFirstPrompt = ref(false)
const send = vi.fn(async () => ({ builtVersion: false }))
const refresh = vi.fn(async () => '')
const restore = vi.fn(async () => {})
const generateTitle = vi.fn(async () => 'BTC Candles')
const stop = vi.fn()
const retry = vi.fn(async () => ({ builtVersion: false }))
const editLastPrompt = vi.fn(() => 'edited prompt')
const hydrate = vi.fn(async () => {})

vi.mock('~/composables/widgets/useWidgetChat', () => ({
  BACKGROUND_BUILD_MSG_ID: 'background-build',
  useWidgetChat: vi.fn(() => ({
    messages,
    send,
    retry,
    editLastPrompt,
    hydrate,
    sending,
    backgroundBuilding,
    stop,
    error,
    history,
    record,
    isFirstPrompt,
    refresh,
    restore,
    generateTitle
  }))
}))

const stubs = {
  UIcon: true,
  UButton: true,
  UKbd: true,
  UiContextMenu: {
    props: ['open', 'x', 'y', 'items', 'showReportBug'],
    emits: ['close'],
    template: '<div v-if="open" data-testid="message-context-menu"><slot name="top" /></div>'
  },
  WidgetsGenerationActivity: true,
  WidgetsVersionHistory: true,
  WidgetsAiGateBanner: { template: '<div class="ai-gate-banner">gate</div>' }
}

beforeEach(() => {
  messages.value = []
  sending.value = false
  backgroundBuilding.value = false
  error.value = null
  history.value = []
  record.value = null
  isFirstPrompt.value = false
  vi.clearAllMocks()
  generateTitle.mockResolvedValue('BTC Candles')
})

async function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(WidgetsPromptChat, {
    props: { widgetId: 'w1', widgetTitle: 'Widget 1', ...props },
    global: { stubs }
  })
}

async function submit(wrapper: any, text: string) {
  const ta = wrapper.find('textarea')
  await ta.setValue(text)
  await ta.trigger('keydown', { key: 'Enter', metaKey: true })
  await new Promise((r) => setTimeout(r))
}

describe('WidgetsPromptChat', () => {
  it('auto-names on the first message when the title is still the default, before sending', async () => {
    isFirstPrompt.value = true
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'btc candlestick chart')

    expect(generateTitle).toHaveBeenCalledWith('btc candlestick chart')
    expect(wrapper.emitted('rename')?.[0]).toEqual(['BTC Candles'])
    expect(send).toHaveBeenCalledWith('btc candlestick chart')
  })

  it('does not auto-name when the widget already has a custom title', async () => {
    isFirstPrompt.value = true
    const wrapper = await mount({ widgetTitle: 'My Custom Name' })
    await submit(wrapper, 'btc candlestick chart')

    expect(generateTitle).not.toHaveBeenCalled()
    expect(wrapper.emitted('rename')).toBeFalsy()
    expect(send).toHaveBeenCalledWith('btc candlestick chart')
  })

  it('does not auto-name once the widget already has versions (isFirstPrompt false)', async () => {
    isFirstPrompt.value = false
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'add a moving average')

    expect(generateTitle).not.toHaveBeenCalled()
    expect(wrapper.emitted('rename')).toBeFalsy()
    expect(send).toHaveBeenCalledWith('add a moving average')
  })

  it('does not auto-name on a follow-up message (thread not empty)', async () => {
    isFirstPrompt.value = true
    messages.value = [{ id: 'a', role: 'user', content: 'first' }]
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'now add volume')

    expect(generateTitle).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith('now add volume')
  })

  it('does not send when disabled (no key / credits)', async () => {
    const wrapper = await mount({ disabled: true })
    await submit(wrapper, 'a chart')
    expect(send).not.toHaveBeenCalled()
  })

  it('shows the AI gate banner for auth-required assistant turns', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'eur/usd' },
      { id: 'a1', role: 'assistant', content: '', error: true, authRequired: true }
    ]
    const wrapper = await mount()
    expect(wrapper.find('.ai-gate-banner').exists()).toBe(true)
  })

  it('opens a message context menu on right-click with copy and edit for the last user prompt', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'first prompt' },
      { id: 'a1', role: 'assistant', content: 'done', usage: { inputTokens: 1200, outputTokens: 340, cacheReadTokens: 0, cacheWriteTokens: 0 } }
    ]
    const wrapper = await mount()
    const bubble = wrapper.find('.rounded-br-sm')
    await bubble.trigger('contextmenu', { clientX: 40, clientY: 60 })
    expect(wrapper.find('[data-testid="message-context-menu"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('in 1.2k · out 340')
  })

  it('shows retry in the context menu for retryable assistant errors', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'Failed to fetch', error: true, retryable: true }
    ]
    const wrapper = await mount()
    const errorCard = wrapper.find('.border-error\\/40')
    await errorCard.trigger('contextmenu', { clientX: 40, clientY: 60 })
    expect(wrapper.find('[data-testid="message-context-menu"]').exists()).toBe(true)
  })

  // The reasoning dial: Fast by default, the other levels one click away.
  it('renders the reasoning dial with Fast selected and switches level on click', async () => {
    localStorage.clear()
    const wrapper = await mount()
    const level = (label: string) => wrapper.find(`button[aria-label="${label}"]`)

    expect(level('Fast').attributes('aria-pressed')).toBe('true')
    expect(level('Balanced').attributes('aria-pressed')).toBe('false')
    expect(level('Deep').exists()).toBe(true)

    await level('Deep').trigger('click')
    expect(level('Deep').attributes('aria-pressed')).toBe('true')
    expect(level('Fast').attributes('aria-pressed')).toBe('false')
  })

  // What each reply cost — so turning reasoning on has a visible price tag.
  it('shows the wall-clock and token count under a settled assistant turn', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'done',
        durationMs: 3240,
        usage: { inputTokens: 1200, outputTokens: 340, cacheReadTokens: 0, cacheWriteTokens: 0 }
      }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('3.2s · 1.5k tokens')
  })

  it('falls back to the built version’s usage, and shows nothing on a turn with neither', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'built it', builtVersion: true, versionId: 'v1' },
      { id: 'u2', role: 'user', content: 'again' },
      { id: 'a2', role: 'assistant', content: 'no accounting on this one' }
    ]
    history.value = [
      { id: 'v1', createdAt: 1, usage: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 } }
    ]
    const wrapper = await mount()
    const meta = wrapper.findAll('p.tabular-nums')
    // a1 has no durationMs (a pre-timing turn) but its version carries usage; a2 has
    // neither, so it gets no line at all — not an empty one with a stray separator.
    expect(meta).toHaveLength(1)
    expect(meta[0]!.text()).toBe('1k tokens')
  })

  it('shows no meta line while a reply is still streaming', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'streaming…', pending: true, durationMs: 3240 }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('3.2s')
  })
})
