// Every settled Copilot turn shows what it cost — wall-clock across the WHOLE tool
// loop plus the tokens it spent — so the reasoning dial carries a visible price tag.
// Settled turns also carry "Went well" / "Report a problem", mirrored from widget chat.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import CopilotChatTab from '~/components/copilot/CopilotChatTab.vue'
import { zeroUsage } from '~/codegen/usage'

const messages = ref<any[]>([])
const status = ref('ready')
const pending = ref<any[]>([])
const activeId = ref<string | null>('conv-1')

// Hoisted so the assertions and the component share one set of spies.
const api = vi.hoisted(() => ({
  send: vi.fn(),
  regenerate: vi.fn(),
  stop: vi.fn()
}))

const { notifyMock, likeFetch, onLinkClick } = vi.hoisted(() => ({
  notifyMock: vi.fn(),
  likeFetch: vi.fn(async (_url: string, _init?: { body: Record<string, unknown> }) => ({ ok: true })),
  onLinkClick: vi.fn()
}))

// The launcher itself is useSiteLaunch's business (and its own suite's); what this
// file owns is that a link rendered ANYWHERE in the transcript reaches it.
mockNuxtImport('useSiteLaunch', () => () => ({
  openFromWidget: vi.fn(), openFromLink: vi.fn(), onLinkClick
}))

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => ({
    messages,
    status,
    pending,
    activeId,
    isEmpty: computed(() => messages.value.length === 0),
    isStreaming: computed(() => status.value === 'streaming'),
    model: ref('claude-opus-4-8'),
    sessionUsage: ref(zeroUsage()),
    copilotPrefs: ref({
      connectorsEnabled: true,
      widgetsEnabled: true,
      webSearch: true,
      tradingEnabled: true,
      reasoningLevel: 'fast',
      controlsOpen: false
    }),
    send: api.send,
    regenerate: api.regenerate,
    stop: api.stop,
    attachFiles: vi.fn(),
    removeAttachment: vi.fn(),
    // The nested thread-tab strip reads these off the same composable. An empty
    // `tabs` renders no strip, keeping these cases about the transcript + composer
    // (CopilotThreadTabs.test.ts covers the strip itself).
    tabs: ref([]),
    openConversation: vi.fn(),
    closeThreadTab: vi.fn(),
    newChat: vi.fn()
  })
}))

const stubs = {
  UIcon: true,
  UButton: true,
  UKbd: true,
  UTooltip: true,
  USelect: true,
  // Named + clickable: the submit button's behaviour in each `status` is under test.
  // 'click' stays out of `emits` so the parent's @click lands natively, exactly as it
  // does on the real component.
  UChatPromptSubmit: {
    name: 'UChatPromptSubmit',
    props: ['status'],
    emits: ['stop', 'reload'],
    template: '<button class="submit" />'
  },
  CopilotAttachment: true,
  CopilotEventItem: { props: ['event', 'active'], template: '<div class="event" />' },
  CopilotReportTurnModal: {
    name: 'CopilotReportTurnModal',
    props: ['open', 'conversationId', 'messageId', 'prompt', 'response', 'thinking', 'events'],
    template: '<div class="report-turn-modal-stub" />'
  },
  // Mirrors the real composer: v-model plus a vanishAndSubmit() that emits `vanish`.
  CommonPlaceholdersAndVanishInput: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'vanish'],
    template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
    methods: {
      vanishAndSubmit(this: any) {
        this.$emit('vanish', this.modelValue)
      }
    }
  }
}

const mount = () => mountSuspended(CopilotChatTab, { global: { stubs } })

/** The turn-cost line, or null when the turn doesn't show one. Targeted rather than
 *  matched against the whole panel — the boot line also contains a "·". */
const metaLine = (wrapper: Awaited<ReturnType<typeof mount>>) => {
  const p = wrapper.find('p.tabular-nums')
  return p.exists() ? p.text() : null
}

const assistant = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  role: 'assistant',
  events: [{ id: 'e1', type: 'text', text: 'done', done: true }],
  status: 'done',
  ...over
})

const usage = (input: number, output: number) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: 0,
  cacheWriteTokens: 0
})

beforeEach(() => {
  messages.value = []
  pending.value = []
  status.value = 'ready'
  activeId.value = 'conv-1'
  onLinkClick.mockClear()
  api.send.mockClear()
  api.regenerate.mockClear()
  notifyMock.mockClear()
  likeFetch.mockReset()
  likeFetch.mockResolvedValue({ ok: true })
  vi.stubGlobal('$fetch', likeFetch)
})

// A failed turn leaves the conversation in 'error' — settled, nothing in flight. The
// composer has to keep working from there, or the panel reads as dead: the user types,
// clicks send, and nothing at all happens for the rest of the thread.
describe('CopilotChatTab composer after a failed turn', () => {
  const type = async (wrapper: Awaited<ReturnType<typeof mount>>, text: string) => {
    const ta = wrapper.find('textarea')
    await ta.setValue(text)
  }

  it('sends a new prompt while the last turn is in error', async () => {
    status.value = 'error'
    const wrapper = await mount()
    await type(wrapper, 'try again please')
    await wrapper.find('button.submit').trigger('click')
    expect(api.send).toHaveBeenCalledWith('try again please')
  })

  it('still blocks a second send while a turn is in flight', async () => {
    status.value = 'streaming'
    const wrapper = await mount()
    await type(wrapper, 'impatient')
    await wrapper.find('button.submit').trigger('click')
    expect(api.send).not.toHaveBeenCalled()
  })

  it('retries the last turn when the composer is empty', async () => {
    status.value = 'error'
    const wrapper = await mount()
    wrapper.findComponent({ name: 'UChatPromptSubmit' }).vm.$emit('reload')
    expect(api.regenerate).toHaveBeenCalled()
  })

  it('never discards typed text to re-run the previous prompt', async () => {
    status.value = 'error'
    const wrapper = await mount()
    await type(wrapper, 'a different question')
    wrapper.findComponent({ name: 'UChatPromptSubmit' }).vm.$emit('reload')
    expect(api.regenerate).not.toHaveBeenCalled()
  })
})

// A URL the copilot answered with — or a source it cited — is a place the user
// wants ON the canvas, exactly like a link inside a widget. The panel delegates
// from the scroller so both the answer markdown and the search-result rows are
// covered by one handler.
describe('CopilotChatTab links', () => {
  const mountWithLink = () => mountSuspended(CopilotChatTab, {
    global: {
      stubs: {
        ...stubs,
        CopilotEventItem: { props: ['event', 'active'], template: '<a class="src" href="https://example.com">source</a>' }
      }
    }
  })

  it('routes a link in the transcript to the site launcher', async () => {
    messages.value = [assistant()]
    const wrapper = await mountWithLink()
    await wrapper.find('a.src').trigger('click')
    expect(onLinkClick).toHaveBeenCalled()
  })

  it('routes a middle click too — that is the escape hatch to a real tab', async () => {
    messages.value = [assistant()]
    const wrapper = await mountWithLink()
    await wrapper.find('a.src').trigger('auxclick', { button: 1 })
    expect(onLinkClick).toHaveBeenCalled()
  })
})

describe('CopilotChatTab turn cost', () => {
  it('shows the wall-clock and token count under a settled turn', async () => {
    messages.value = [assistant({ durationMs: 12_400, usage: usage(3000, 200) })]
    expect(metaLine(await mount())).toBe('12.4s · 3.2k tokens')
  })

  it('shows nothing while the turn is still running', async () => {
    messages.value = [assistant({ status: 'running', durationMs: 12_400, usage: usage(3000, 200) })]
    expect(metaLine(await mount())).toBeNull()
  })

  it('still reports the cost of a turn that errored — the tokens were spent', async () => {
    messages.value = [assistant({ status: 'error', durationMs: 4_000, usage: usage(900, 100) })]
    expect(metaLine(await mount())).toBe('4s · 1k tokens')
  })

  it('shows the time alone on a turn that spent no tokens — no stray separator', async () => {
    messages.value = [assistant({ durationMs: 800 })]
    expect(metaLine(await mount())).toBe('800ms')
  })
})

describe('CopilotChatTab like / report buttons', () => {
  function reportModal(wrapper: Awaited<ReturnType<typeof mount>>) {
    return wrapper.findComponent({ name: 'CopilotReportTurnModal' })
  }

  it('shows Went well and Report under a settled assistant turn', async () => {
    messages.value = [assistant()]
    const wrapper = await mount()
    expect(wrapper.find('button.like-turn-btn').exists()).toBe(true)
    expect(wrapper.find('button.report-turn-btn').exists()).toBe(true)
  })

  it('hides both buttons while the turn is still running', async () => {
    messages.value = [assistant({ status: 'running' })]
    const wrapper = await mount()
    expect(wrapper.find('button.like-turn-btn').exists()).toBe(false)
    expect(wrapper.find('button.report-turn-btn').exists()).toBe(false)
  })

  it('still offers both on a turn that errored — that is when a user wants to flag it', async () => {
    messages.value = [assistant({ status: 'error' })]
    const wrapper = await mount()
    expect(wrapper.find('button.like-turn-btn').exists()).toBe(true)
    expect(wrapper.find('button.report-turn-btn').exists()).toBe(true)
  })

  it('sends this turn\'s ids and flips to a disabled Thanks! state on success', async () => {
    messages.value = [assistant()]
    const wrapper = await mount()

    await wrapper.find('button.like-turn-btn').trigger('click')
    await new Promise((r) => setTimeout(r))

    expect(likeFetch).toHaveBeenCalledWith('/api/copilot/like', {
      method: 'POST',
      body: { conversationId: 'conv-1', messageId: 'a1' }
    })
    const btn = wrapper.find('button.like-turn-btn')
    expect(btn.attributes('disabled')).toBeDefined()
    expect(btn.text()).toContain('Thanks!')
  })

  it('leaves the button clickable and notifies on failure, without marking it liked', async () => {
    likeFetch.mockRejectedValueOnce(new Error('network down'))
    messages.value = [assistant()]
    const wrapper = await mount()

    await wrapper.find('button.like-turn-btn').trigger('click')
    await new Promise((r) => setTimeout(r))

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
    const btn = wrapper.find('button.like-turn-btn')
    expect(btn.attributes('disabled')).toBeUndefined()
    expect(btn.text()).not.toContain('Thanks!')
  })

  it('opens the report modal with this turn\'s conversation details', async () => {
    messages.value = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'what moved markets?' }] },
      assistant({
        events: [
          { id: 't1', type: 'thinking', text: 'checking headlines', done: true },
          { id: 's1', type: 'search', useId: 'u', query: 'markets today', status: 'done', startedAt: 1 },
          { id: 'e1', type: 'text', text: 'Here is a summary.', done: true }
        ]
      })
    ]
    const wrapper = await mount()

    expect(reportModal(wrapper).props('open')).toBe(false)
    await wrapper.find('button.report-turn-btn').trigger('click')

    expect(reportModal(wrapper).props()).toMatchObject({
      open: true,
      conversationId: 'conv-1',
      messageId: 'a1',
      prompt: 'what moved markets?',
      response: 'Here is a summary.',
      thinking: 'checking headlines',
      events: '[search done] markets today'
    })
  })
})
