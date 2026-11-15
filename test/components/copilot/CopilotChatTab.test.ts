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
  stop: vi.fn(),
  compactContext: vi.fn(async () => true)
}))

// How full the next request is — drives the ring's colour and whether the composer
// offers Compact. A ref so a case can set the fill it wants to test.
const contextTokens = ref(0)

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
    contextTokens,
    contextRatio: computed(() => Math.min(1, contextTokens.value / 200_000)),
    compactContext: api.compactContext,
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
  contextTokens.value = 0
  onLinkClick.mockClear()
  api.send.mockClear()
  api.regenerate.mockClear()
  api.compactContext.mockClear()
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

// The send row used to live inside the resizable overflow box with the
// textarea. A rows=3 field ate the 112px and clipped attach / model / send
// (and the clock below) off the bottom of the panel.
describe('CopilotChatTab composer chrome', () => {
  it('keeps the send button outside the height-clipped prompt box', async () => {
    const wrapper = await mount()
    const submit = wrapper.find('button.submit')
    expect(submit.exists()).toBe(true)
    const clipped = [...wrapper.findAll('[style*="height:"]')].some((box) =>
      box.classes().includes('overflow-hidden') && box.element.contains(submit.element)
    )
    expect(clipped).toBe(false)
    expect(wrapper.find('.controls-bar').exists()).toBe(true)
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
    expect(metaLine(await mount())).toBe('12.4s · 200 tokens')
  })

  it('shows nothing while the turn is still running', async () => {
    messages.value = [assistant({ status: 'running', durationMs: 12_400, usage: usage(3000, 200) })]
    expect(metaLine(await mount())).toBeNull()
  })

  it('still reports the cost of a turn that errored — the tokens were spent', async () => {
    messages.value = [assistant({ status: 'error', durationMs: 4_000, usage: usage(900, 100) })]
    expect(metaLine(await mount())).toBe('4s · 100 tokens')
  })

  it('does not present a 120k prompt / cache prefix as the answer’s tokens', async () => {
    messages.value = [assistant({
      durationMs: 2_000,
      usage: { inputTokens: 2_000, outputTokens: 80, cacheReadTokens: 118_000, cacheWriteTokens: 0 }
    })]
    expect(metaLine(await mount())).toBe('2s · 80 tokens')
  })

  it('shows the time alone on a turn that spent no tokens — no stray separator', async () => {
    messages.value = [assistant({ durationMs: 800, events: [] })]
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

// Every send re-transmits the whole transcript, so a long thread pays for its own
// history on every question. Compaction trades the oldest turns for a summary — and the
// composer has to say when that's worth doing, since nothing else in the panel does.
describe('CopilotChatTab context compaction', () => {
  // The shared `stubs` flatten UTooltip to a slot-less auto-stub, which would swallow
  // the buttons under test. This mirrors the real wrapper: transparent, renders its
  // trigger.
  const tipStubs = {
    ...stubs,
    UTooltip: { props: ['text', 'kbds'], template: '<div class="tip" :title="text"><slot /></div>' },
    UButton: {
      props: ['icon', 'disabled', 'ui', 'color', 'variant', 'size', 'square'],
      template: '<button class="ubtn" :disabled="disabled" v-bind="$attrs" />'
    }
  }
  const mountTips = () => mountSuspended(CopilotChatTab, { global: { stubs: tipStubs } })

  const longThread = () => Array.from({ length: 8 }, (_, i) =>
    i % 2 === 0
      ? { id: `u${i}`, role: 'user', parts: [{ type: 'text', text: `q${i}` }] }
      : assistant({ id: `a${i}` })
  )

  const compactBtn = (wrapper: Awaited<ReturnType<typeof mountTips>>) =>
    wrapper.find('button.context-compact[aria-label="Compact"]')

  it('hides Compact while the thread is still cheap to re-send', async () => {
    messages.value = longThread()
    contextTokens.value = 20_000 // 10%
    const wrapper = await mountTips()
    expect(compactBtn(wrapper).exists()).toBe(false)
  })

  it('offers Compact from a quarter of the budget — long before it is a problem', async () => {
    messages.value = longThread()
    contextTokens.value = 60_000 // 30%
    const wrapper = await mountTips()
    expect(compactBtn(wrapper).exists()).toBe(true)
    // And it sits with the meter it explains, not across the composer from it.
    expect(wrapper.find('.controls-bar-end .context-compact').exists()).toBe(true)
    expect(wrapper.find('.controls-bar-end .context-badge').exists()).toBe(true)
  })

  it('compacts the conversation when it is pressed', async () => {
    messages.value = longThread()
    contextTokens.value = 160_000
    const wrapper = await mountTips()
    await compactBtn(wrapper).trigger('click')
    expect(api.compactContext).toHaveBeenCalledTimes(1)
  })

  it('never compacts mid-turn — the transcript is being written', async () => {
    messages.value = longThread()
    contextTokens.value = 160_000
    status.value = 'streaming'
    const wrapper = await mountTips()
    await compactBtn(wrapper).trigger('click')
    expect(api.compactContext).not.toHaveBeenCalled()
  })

  it('reads the fill as a percentage in the ring', async () => {
    messages.value = longThread()
    contextTokens.value = 60_000 // 30%
    const wrapper = await mountTips()
    expect(wrapper.find('.context-badge-level').text()).toBe('30')
  })

  it('warns on the ring at 75% and escalates at 95%, where the next send folds it', async () => {
    contextTokens.value = 100_000 // 50% — the fold is offered here, but nothing is wrong
    expect((await mountTips()).find('.context-badge').classes()).not.toContain('is-warning')

    contextTokens.value = 160_000
    expect((await mountTips()).find('.context-badge').classes()).toContain('is-warning')

    contextTokens.value = 196_000
    const critical = await mountTips()
    expect(critical.find('.context-badge').classes()).toContain('is-critical')
    expect(critical.find('.context-badge').classes()).not.toContain('is-warning')
  })

  it('renders compacted history as a card, with its summary collapsed', async () => {
    messages.value = [
      {
        id: 's1',
        role: 'user',
        summary: {
          text: 'The user is building a BTC dashboard.',
          droppedMessages: 12,
          tokensBefore: 180_000,
          tokensAfter: 4_000,
          at: 1
        }
      },
      { id: 'u9', role: 'user', parts: [{ type: 'text', text: 'carry on' }] }
    ]
    const wrapper = await mount()
    const card = wrapper.find('.copilot-compacted')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('Compacted 12 earlier messages')
    expect(card.text()).toContain('180k')
    expect(card.text()).toContain('4k')
    // Collapsed by default — the point of compacting is not to re-read it.
    expect(card.text()).not.toContain('building a BTC dashboard')

    await card.find('button').trigger('click')
    expect(wrapper.find('.copilot-compacted').text()).toContain('building a BTC dashboard')
  })

  it('never renders a summary turn as something the user said', async () => {
    messages.value = [
      { id: 's1', role: 'user', summary: { text: 'earlier work', droppedMessages: 4, tokensBefore: 10, tokensAfter: 2, at: 1 } }
    ]
    const wrapper = await mount()
    // The user-bubble branch is `v-else-if`, so a summary can never take it.
    expect(wrapper.find('.bg-primary\\/10.px-3').exists()).toBe(false)
  })
})

describe('CopilotChatTab reading history', () => {
  it('offers new messages below without pulling the reader away, and resets on thread change', async () => {
    messages.value=[assistant()]
    const wrapper=await mount()
    const scroll=wrapper.find('.copilot-scroll')
    Object.defineProperties(scroll.element,{scrollHeight:{configurable:true,value:1000},clientHeight:{configurable:true,value:200}})
    scroll.element.scrollTop=0
    await scroll.trigger('scroll')
    expect(wrapper.find('[data-testid="copilot-jump-latest"]').text()).toContain('Go to latest messages')
    messages.value=[...messages.value,assistant({id:'a2'})]
    await wrapper.vm.$nextTick()
    const jump=wrapper.find('[data-testid="copilot-jump-latest"]')
    expect(jump.text()).toContain('New messages below')
    expect(scroll.element.scrollTop).toBe(0)
    await jump.trigger('click')
    expect(scroll.element.scrollTop).toBe(1000)
    scroll.element.scrollTop=0
    await scroll.trigger('scroll')
    activeId.value='conv-2'
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(scroll.element.scrollTop).toBe(1000)
    wrapper.unmount()
  })
})
