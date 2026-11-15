import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import WidgetsPromptChat from '~/components/widgets/PromptChat.vue'

// PromptChat owns the auto-title-on-first-message flow (moved out of PromptPanel):
// on the widget's very first chat message, if it still carries its default "Widget N"
// name, derive a title and emit `rename` BEFORE sending. The turn loop itself lives
// in useWidgetChat, which is mocked here to a controlled stand-in.

const messages = ref<any[]>([])
const sending = ref(false)
// This tab's live build. useWidgetGeneration is per-widget shared state, so the mock
// hands these to every caller asking for 'w1' (PromptChat, the transcript, the status
// line) and an idle store to any other key.
const generating = ref(false)
const liveEvents = ref<any[]>([])
const backgroundBuilding = ref(false)
const error = ref<string | null>(null)
const history = ref<any[]>([])
const record = ref<any>(null)
const isFirstPrompt = ref(false)
const send = vi.fn(async () => ({ builtVersion: false }))
const refresh = vi.fn(async () => '')
const restore = vi.fn(async () => {})
// Moving the READING head. Distinct from restore(): the rail no longer swaps the code
// a live widget is running just because you looked at an older commit.
const select = vi.fn()
const selectedVersion = ref<any>(null)
const generateTitle = vi.fn(async () => 'BTC Candles')
const stop = vi.fn(() => [] as any[])
const retry = vi.fn(async () => ({ builtVersion: false }))
const editLastPrompt = vi.fn(() => 'edited prompt')
const hydrate = vi.fn(async () => {})
// How full the next request is — drives the ring's colour and whether the composer
// offers Compact. Refs so a case can set the fill it wants to test.
const contextTokens = ref(0)
const contextRatio = ref(0)
const contextLimit = ref(200_000)
const compacting = ref(false)
const compactContext = vi.fn(async () => true)
// Composer state shared across instances (queue / mode / notes), and the cost summary.
const queue = ref<any[]>([])
const mode = ref<'build' | 'plan'>('build')
const notes = ref<any[]>([])
const enqueue = vi.fn((item: any) => { queue.value = [...queue.value, { id: `q${queue.value.length}`, at: 1, ...item }] })
const dequeue = vi.fn((id: string) => { queue.value = queue.value.filter((q) => q.id !== id) })
// Editing a queued prompt in place, and the queue's pause.
const editingQueuedId = ref<string | null>(null)
const queueHold = ref<any>(null)
const beginEditQueued = vi.fn((id: string) => { editingQueuedId.value = id })
const endEditQueued = vi.fn((id: string, text?: string) => {
  editingQueuedId.value = null
  if (text !== undefined) queue.value = queue.value.map((q) => (q.id === id ? { ...q, text } : q))
})
const resumeQueue = vi.fn(() => { queueHold.value = null })
const setMode = vi.fn((next: 'build' | 'plan') => { mode.value = next })
const note = vi.fn()
const reset = vi.fn()

// Composer context: the connections pinned to this conversation and the files
// staged on the next turn. Both are per-widget stores of their own, mocked here so
// the component test drives them directly instead of through localStorage + a
// FileReader.
const prefs = ref<any>({ reasoningLevel: 'fast', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] })
const toggleVenue = vi.fn((id: string) => {
  const list = prefs.value.venueIds as string[]
  prefs.value = { ...prefs.value, venueIds: list.includes(id) ? list.filter((v) => v !== id) : [...list, id] }
})
const toggle = vi.fn((key: 'webSearch' | 'team') => {
  prefs.value = { ...prefs.value, [key]: !prefs.value[key] }
})
const setTeam = vi.fn((on: boolean) => { prefs.value = { ...prefs.value, team: on } })
const setQueueMode = vi.fn((m: string) => { prefs.value = { ...prefs.value, queueMode: m } })
// Turbo's cost consent, remembered per device.
const turboRemembered = ref(false)
const rememberTurbo = vi.fn(() => { turboRemembered.value = true })
const toggleReasoning = vi.fn(() => {
  prefs.value = { ...prefs.value, reasoningLevel: prefs.value.reasoningLevel === 'fast' ? 'balanced' : 'fast' }
})
const stagedAttachments = ref<any[]>([])
const removeAttachment = vi.fn()

// Who is looking. The rail's jump is gated on the viewer owning the thread, which is
// decided by comparing the signed-in id against each version's commit-time stamp.
const userId = ref<string | null>('me')
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: vi.fn(() => ({ userId }))
}))

vi.mock('~/composables/widgets/useWidgetChatPrefs', () => ({
  useTurboConsent: vi.fn(() => ({ remembered: turboRemembered, remember: rememberTurbo, forget: vi.fn() })),
  useWidgetChatPrefs: vi.fn(() => ({
    prefs,
    toggle,
    setTeam,
    setQueueMode,
    setReasoning: vi.fn(),
    toggleReasoning,
    toggleVenue,
    clearVenues: vi.fn()
  }))
}))

vi.mock('~/composables/widgets/useWidgetChatAttachments', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useWidgetChatAttachments: vi.fn(() => ({
    staged: stagedAttachments,
    addFiles: vi.fn(async () => ({ accepted: [], rejected: [] })),
    remove: removeAttachment,
    clear: vi.fn()
  }))
}))

const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

// "Went well" — the like button POSTs straight to $fetch (no modal), so it's
// stubbed globally the same way ReportBuildModal.test.ts stubs it for the report send.
const likeFetch = vi.fn(async (_url: string, _init?: { body: Record<string, unknown> }) => ({ ok: true }))

vi.mock('~/composables/widgets/useWidgetChat', () => ({
  useWidgetChat: vi.fn(() => ({
    messages,
    send,
    prewarm: vi.fn(async () => {}),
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
    select,
    selectedVersion: computed(() => selectedVersion.value ?? history.value.find((v) => v.id === record.value?.activeVersionId) ?? null),
    generateTitle,
    contextTokens,
    contextLimit,
    contextRatio,
    compacting,
    compactContext,
    queue,
    enqueue,
    dequeue,
    takeQueue: vi.fn(() => []),
    editingQueuedId,
    queueHold,
    beginEditQueued,
    endEditQueued,
    resumeQueue,
    mode,
    setMode,
    notes,
    note,
    clearNotes: vi.fn(),
    reset,
    cost: computed(() => ({ turns: 0, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } })),
    activeVersion: ref(null),
    latestVersion: ref(null)
  }))
}))

// The live generation store the transcript paints the pending turn from.
vi.mock('~/composables/codegen/useWidgetGeneration', () => ({
  useWidgetGeneration: vi.fn((id: string) => ({
    generating: id === 'w1' ? generating : ref(false),
    streamedCode: ref(''),
    streamPath: ref(''),
    error: ref(null),
    revision: ref(0),
    phase: ref('idle'),
    thinking: ref(''),
    docReads: ref([]),
    searches: ref([]),
    probes: ref([]),
    agents: ref([]),
    startedAt: ref(null),
    events: id === 'w1' ? liveEvents : ref([]),
    outputChars: ref(0),
    chatMessages: messages,
    activeTurnId: ref(null)
  }))
}))

const stubs = {
  UIcon: true,
  // Real <button> so aria-label queries and @click handlers work (true stubs swallow both).
  UButton: {
    props: ['disabled', 'loading', 'icon', 'size', 'color', 'variant'],
    emits: ['click'],
    template: '<button :disabled="disabled || loading" v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>'
  },
  UKbd: true,
  UiContextMenu: {
    props: ['open', 'x', 'y', 'items', 'showReportBug'],
    emits: ['close'],
    template: '<div v-if="open" data-testid="message-context-menu"><slot name="top" /></div>'
  },
  WidgetsGenerationActivity: true,
  // The live build stage (tested on its own in CodeStream.test.ts) — stubbed to a
  // findable marker so this suite can assert WHEN the composer shows it.
  WidgetsCodeStream: { template: '<div class="code-stage-stub" />' },
  // The version timeline (tested on its own in VersionRail.test.ts) — a findable
  // marker here so this suite can assert WHEN the rail is shown, what the host feeds
  // it, and how the host answers each of its two clicks. The jumpable ids are
  // published into the DOM because deciding them (account + thread) is the HOST's
  // job, and that decision is what this suite is here to pin down.
  WidgetsVersionRail: {
    props: ['history', 'activeVersionId', 'jumpableIds'],
    emits: ['select', 'jump'],
    template: `<div class="version-rail-stub" :data-jumpable="(jumpableIds || []).join(',')">
      <button class="rail-select" @click="$emit('select', history[0].id)" />
      <button class="rail-select-gone" @click="$emit('select', 'pruned-version')" />
      <button class="rail-jump" @click="$emit('jump', history[0].id)" />
    </div>`
  },
  WidgetsAiGateBanner: { template: '<div class="ai-gate-banner">gate</div>' },
  // The real modal touches IndexedDB (getVersionLogs) the moment it opens — stubbed
  // here to a findable marker so this suite can assert what the host feeds it
  // without a fake IDB. Tested on its own in ReportBuildModal.test.ts.
  WidgetsReportBuildModal: {
    name: 'WidgetsReportBuildModal',
    props: ['open', 'widgetId', 'messageId', 'turnId', 'versionId', 'prompt', 'code', 'response', 'thinking'],
    template: '<div class="report-build-modal-stub" />'
  }
}

beforeEach(() => {
  // Like state is shared per widget (useState) — a liked turn from one case must not
  // short-circuit the next.
  clearNuxtState('nexow-widget-liked-w1')
  messages.value = []
  sending.value = false
  generating.value = false
  liveEvents.value = []
  backgroundBuilding.value = false
  error.value = null
  history.value = []
  record.value = null
  selectedVersion.value = null
  isFirstPrompt.value = false
  contextTokens.value = 0
  contextRatio.value = 0
  compacting.value = false
  compactContext.mockClear()
  queue.value = []
  editingQueuedId.value = null
  queueHold.value = null
  turboRemembered.value = false
  mode.value = 'build'
  notes.value = []
  stop.mockReturnValue([])
  prefs.value = { reasoningLevel: 'fast', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] }
  stagedAttachments.value = []
  userId.value = 'me'
  vi.clearAllMocks()
  generateTitle.mockResolvedValue('BTC Candles')
  likeFetch.mockReset()
  likeFetch.mockResolvedValue({ ok: true })
  vi.stubGlobal('$fetch', likeFetch)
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
  await ta.trigger('keydown', { key: 'Enter' })
  await new Promise((r) => setTimeout(r))
}

describe('WidgetsPromptChat', () => {
  it('auto-names on the first message when the title is still the default, before sending', async () => {
    isFirstPrompt.value = true
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'btc candlestick chart')

    expect(generateTitle).toHaveBeenCalledWith('btc candlestick chart')
    expect(wrapper.emitted('rename')?.[0]).toEqual(['BTC Candles'])
    expect(send).toHaveBeenCalledWith('btc candlestick chart', expect.objectContaining({ plan: false }))
  })

  it('does not auto-name when the widget already has a custom title', async () => {
    isFirstPrompt.value = true
    const wrapper = await mount({ widgetTitle: 'My Custom Name' })
    await submit(wrapper, 'btc candlestick chart')

    expect(generateTitle).not.toHaveBeenCalled()
    expect(wrapper.emitted('rename')).toBeFalsy()
    expect(send).toHaveBeenCalledWith('btc candlestick chart', expect.objectContaining({ plan: false }))
  })

  it('does not auto-name once the widget already has versions (isFirstPrompt false)', async () => {
    isFirstPrompt.value = false
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'add a moving average')

    expect(generateTitle).not.toHaveBeenCalled()
    expect(wrapper.emitted('rename')).toBeFalsy()
    expect(send).toHaveBeenCalledWith('add a moving average', expect.anything())
  })

  it('does not auto-name on a follow-up message (thread not empty)', async () => {
    isFirstPrompt.value = true
    messages.value = [{ id: 'a', role: 'user', content: 'first' }]
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'now add volume')

    expect(generateTitle).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith('now add volume', expect.anything())
  })

  it('does not send when disabled (no key / credits)', async () => {
    const wrapper = await mount({ disabled: true })
    await submit(wrapper, 'a chart')
    expect(send).not.toHaveBeenCalled()
  })

  // "Esc to interrupt" held only while the textarea had focus. Reading the reply or
  // clicking the status line leaves focus elsewhere in the chat, and Esc did nothing.
  it('stops on Esc from anywhere in the chat while a turn runs — once, not twice', async () => {
    sending.value = true
    const wrapper = await mount()
    await wrapper.find('.chat-col').trigger('keydown', { key: 'Escape' })
    expect(stop).toHaveBeenCalledTimes(1)

    // The composer's own Esc stops the turn itself and claims the key.
    await wrapper.find('textarea').trigger('keydown', { key: 'Escape' })
    expect(stop).toHaveBeenCalledTimes(2)

    sending.value = false
    await nextTick()
    await wrapper.find('.chat-col').trigger('keydown', { key: 'Escape' })
    expect(stop).toHaveBeenCalledTimes(2)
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

  it('shows sent time, copy, and edit under the latest user bubble', async () => {
    const at = Date.now() - 60_000
    messages.value = [
      { id: 'u1', role: 'user', content: 'first prompt', at },
      { id: 'a1', role: 'assistant', content: 'done' }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('1m')
    const actions = wrapper.findAll('.user-msg-action')
    expect(actions.some((b) => b.attributes('aria-label') === 'Copy')).toBe(true)
    const edit = actions.find((b) => b.attributes('aria-label') === 'Edit')
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    expect(editLastPrompt).toHaveBeenCalled()
  })

  it('offers edit only on the latest typed user turn, not on older or auto-repair ones', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'first', at: Date.now() - 120_000 },
      { id: 'a1', role: 'assistant', content: 'ok' },
      { id: 'u2', role: 'user', content: 'second', at: Date.now() - 60_000 },
      { id: 'a2', role: 'assistant', content: 'ok' },
      { id: 'u3', role: 'user', content: 'auto repair', at: Date.now(), auto: true },
      { id: 'a3', role: 'assistant', content: 'fixed' }
    ]
    const wrapper = await mount()
    const edits = wrapper.findAll('.user-msg-action').filter((b) => b.attributes('aria-label') === 'Edit')
    // Latest typed prompt is u2 — the trailing auto chip must not steal the affordance.
    expect(edits).toHaveLength(1)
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

  // A turn the stream cut off before the model said anything used to settle as an
  // ordinary, successful assistant message — rendering as a BLANK bubble with a
  // duration under it. Nothing explained it and nothing offered a way out.
  it('explains a turn that came back empty, instead of rendering a blank bubble', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'Build it' },
      { id: 'a1', role: 'assistant', content: '', error: true, retryable: true, emptyReply: true }
    ]
    const wrapper = await mount()
    const errorCard = wrapper.find('.border-error\\/40')
    expect(errorCard.exists()).toBe(true)
    expect(errorCard.text()).toContain('The reply never arrived')
    // …and it is recoverable (retryable ⇒ the menu offers Retry), which a blank
    // bubble never was.
    await errorCard.trigger('contextmenu', { clientX: 40, clientY: 60 })
    expect(wrapper.find('[data-testid="message-context-menu"]').exists()).toBe(true)
  })

  it('says what a server-side failure said, not "check your connection"', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'Build it' },
      { id: 'a1', role: 'assistant', content: '', error: true, retryable: true, errorDetail: 'Request body too large' }
    ]
    const wrapper = await mount()
    const errorCard = wrapper.find('.border-error\\/40')
    expect(errorCard.text()).toContain('The request failed')
    expect(errorCard.text()).toContain('Request body too large')
    expect(errorCard.text()).not.toContain("Couldn't reach the AI")
  })

  it('never prices a failed turn — no duration/token line under an error card', async () => {
    // turnMetaById skips errored turns; the blank bubble's "671ms" was the tell that
    // the empty turn had been settled as a SUCCESS.
    messages.value = [
      { id: 'u1', role: 'user', content: 'Build it' },
      { id: 'a1', role: 'assistant', content: '', error: true, retryable: true, emptyReply: true, durationMs: 671 }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('671ms')
  })

  // The composer offers CONTEXT (files + connections) and a plain Reasoning on/off,
  // rather than the old 3-way Fast/Balanced/Deep dial — how hard to think was a knob
  // that cost a toolbar row for little gain, so only "show it or don't" survived.
  it('offers the "+" context menu and a plain Reasoning toggle, not the old dial', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button.composer-plus').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Reasoning"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Fast"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Balanced"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Deep"]').exists()).toBe(false)
  })

  // Turbo runs a parallel team of up to 20 agents — every agent spends tokens, so it reads
  // as off unless the widget opted in, and switching it on asks first.
  describe('the Turbo toggle', () => {
    it('is off unless the widget opted in, and asks for the cost before turning on', async () => {
      prefs.value = { reasoningLevel: 'balanced', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] }
      const wrapper = await mount()
      const button = wrapper.find('button[aria-label="Turbo"]')
      expect(button.attributes('aria-pressed')).toBe('false')
      await button.trigger('click')
      // Not on yet: the consent dialog is open.
      expect(setTeam).not.toHaveBeenCalled()
      const consent = wrapper.findComponent({ name: 'WidgetsChatTurboConsent' })
      expect(consent.props('open')).toBe(true)
      expect(consent.props('purpose')).toBe('turbo')
      consent.vm.$emit('confirm', false)
      await nextTick()
      expect(setTeam).toHaveBeenCalledWith(true)
      expect(prefs.value.team).toBe(true)
      expect(rememberTurbo).not.toHaveBeenCalled()
    })

    it('turns on straight away once this device said "don\'t ask again", and off without asking', async () => {
      turboRemembered.value = true
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Turbo"]').trigger('click')
      expect(setTeam).toHaveBeenLastCalledWith(true)
      expect(wrapper.findComponent({ name: 'WidgetsChatTurboConsent' }).props('open')).toBe(false)
      await nextTick()
      await wrapper.find('button[aria-label="Turbo"]').trigger('click')
      expect(setTeam).toHaveBeenLastCalledWith(false)
    })

    it('remembers the consent when asked to', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Turbo"]').trigger('click')
      wrapper.findComponent({ name: 'WidgetsChatTurboConsent' }).vm.$emit('confirm', true)
      await nextTick()
      expect(rememberTurbo).toHaveBeenCalledTimes(1)
      expect(setTeam).toHaveBeenCalledWith(true)
    })
  })

  describe('the Reasoning toggle', () => {
    it('sits after Web in the toolbar, before Turbo', async () => {
      const wrapper = await mount()
      const labels = wrapper.findAll('.composer-toggle').map((b) => b.attributes('aria-label'))
      expect(labels).toEqual(['Web', 'Reasoning', 'Turbo'])
    })

    it('reflects off (Fast) and on (anything else) in its pressed state', async () => {
      prefs.value = { reasoningLevel: 'fast', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] }
      const off = await mount()
      expect(off.find('button[aria-label="Reasoning"]').attributes('aria-pressed')).toBe('false')

      prefs.value = { reasoningLevel: 'balanced', webSearch: false, team: false, queueMode: 'sequential', venueIds: [] }
      const on = await mount()
      expect(on.find('button[aria-label="Reasoning"]').attributes('aria-pressed')).toBe('true')
    })

    it('flips reasoning on click — the switch that also decides what lands in chat history', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Reasoning"]').trigger('click')
      expect(toggleReasoning).toHaveBeenCalledTimes(1)
    })
  })

  it('chips the connections pinned to this conversation, and unpins one on click', async () => {
    prefs.value = { reasoningLevel: 'fast', webSearch: false, venueIds: ['binance'] }
    const wrapper = await mount()
    const chip = wrapper.find('.context-chip')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toContain('Binance')

    await chip.find('.context-chip-x').trigger('click')
    expect(toggleVenue).toHaveBeenCalledWith('binance')
  })

  it('chips the files staged for the next turn, and drops one on click', async () => {
    stagedAttachments.value = [{ id: 'f1', kind: 'image', name: 'mock.png', mediaType: 'image/png', data: 'AAA', url: 'data:image/png;base64,AAA' }]
    const wrapper = await mount()
    const chip = wrapper.find('.context-chip')
    expect(chip.text()).toContain('mock.png')

    await chip.find('.context-chip-x').trigger('click')
    expect(removeAttachment).toHaveBeenCalledWith('f1')
  })

  // Mid-build the composer stays a composer: the controls are disabled (never hidden,
  // so the row does not reflow), Send becomes Stop, and the status line appears.
  it('while sending, keeps the context chips, disables the controls, swaps Send for Stop and shows the status line', async () => {
    prefs.value = { reasoningLevel: 'fast', webSearch: false, venueIds: ['binance'] }
    stagedAttachments.value = [{ id: 'f1', kind: 'pdf', name: 'spec.pdf', mediaType: 'application/pdf', data: 'AAA' }]
    sending.value = true
    const wrapper = await mount()

    expect(wrapper.findAll('.context-chip')).toHaveLength(2)
    // No unpin/remove affordances — the turn already carries them.
    expect(wrapper.find('.context-chip-x').exists()).toBe(false)
    expect(wrapper.find('button.composer-plus').attributes('disabled')).toBeDefined()
    expect(wrapper.find('button[aria-label="Web"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[aria-label="Stop"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Send"]').exists()).toBe(false)
    expect(wrapper.find('.wc-status').exists()).toBe(true)
    // The textarea stays usable: Enter queues the next prompt.
    expect(wrapper.find('textarea').attributes('disabled')).toBeUndefined()
  })

  // While the model reasons, the open thinking row hosts the status line — and the
  // pinned one under the thread steps aside, so the turn shows ONE status, not two.
  it('moves the status line into the open thinking row of a build running in this tab', async () => {
    sending.value = true
    generating.value = true
    liveEvents.value = [{ id: 'th1', type: 'thinking', text: 'Weighing the sources', done: false }]
    messages.value = [
      { id: 'u1', role: 'user', content: 'a BTC chart' },
      { id: 'a1', role: 'assistant', content: '', pending: true }
    ]
    const wrapper = await mount()
    expect(wrapper.findAll('.wc-status')).toHaveLength(1)
    expect(wrapper.find('.wc-think-status .wc-status').exists()).toBe(true)

    // Reasoning done: the status line returns under the thread.
    liveEvents.value = [{ id: 'th1', type: 'thinking', text: 'Weighing the sources', done: true }]
    await nextTick()
    expect(wrapper.findAll('.wc-status')).toHaveLength(1)
    expect(wrapper.find('.wc-think-status').exists()).toBe(false)
  })

  it('queues a prompt typed while a turn runs instead of sending it', async () => {
    sending.value = true
    const wrapper = await mount()
    await submit(wrapper, 'then add a dark theme')
    expect(send).not.toHaveBeenCalled()
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ text: 'then add a dark theme' }))
    expect(wrapper.find('.wc-queue-item').text()).toContain('then add a dark theme')
  })

  describe('the queue', () => {
    it('puts the edit button right after the remove button on each row', async () => {
      sending.value = true
      queue.value = [{ id: 'q1', text: 'add a legend', at: 1 }]
      const wrapper = await mount()
      const buttons = wrapper.find('.wc-queue-item').findAll('button').map((b) => b.attributes('aria-label'))
      expect(buttons).toEqual(['Remove from queue', 'Edit queued prompt'])
    })

    it('edits a queued prompt in place: Enter saves, Esc cancels', async () => {
      sending.value = true
      queue.value = [{ id: 'q1', text: 'add a legend', at: 1 }]
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Edit queued prompt"]').trigger('click')
      expect(beginEditQueued).toHaveBeenCalledWith('q1')
      await nextTick()
      const editor = wrapper.find('.wc-queue-editor')
      expect((editor.element as HTMLTextAreaElement).value).toBe('add a legend')
      await editor.setValue('add a legend at the bottom')
      await editor.trigger('keydown', { key: 'Enter' })
      expect(endEditQueued).toHaveBeenCalledWith('q1', 'add a legend at the bottom')
      await nextTick()
      expect(wrapper.find('.wc-queue-item').text()).toContain('add a legend at the bottom')

      await wrapper.find('button[aria-label="Edit queued prompt"]').trigger('click')
      await nextTick()
      await wrapper.find('.wc-queue-editor').trigger('keydown', { key: 'Escape' })
      expect(endEditQueued).toHaveBeenLastCalledWith('q1')
      // Esc in the queue editor closes the edit; it must not stop the running build.
      expect(stop).not.toHaveBeenCalled()
    })

    it('offers In order / Parallel once two prompts wait, and Parallel asks for Turbo\'s cost first', async () => {
      sending.value = true
      queue.value = [{ id: 'q1', text: 'add a legend', at: 1 }, { id: 'q2', text: 'dark theme', at: 2 }]
      const wrapper = await mount()
      const modes = wrapper.findAll('.wc-queue-mode')
      expect(modes.map((b) => b.text())).toEqual(['In order', 'Parallel'])
      expect(modes[0]!.attributes('aria-checked')).toBe('true')
      await modes[1]!.trigger('click')
      expect(setQueueMode).not.toHaveBeenCalled()
      const consent = wrapper.findComponent({ name: 'WidgetsChatTurboConsent' })
      expect(consent.props('purpose')).toBe('queue')
      consent.vm.$emit('confirm', false)
      await nextTick()
      expect(setQueueMode).toHaveBeenCalledWith('parallel')
      expect(setTeam).not.toHaveBeenCalled()
    })

    it('says why a paused queue waits, and Resume carries on', async () => {
      sending.value = true
      queue.value = [{ id: 'q1', text: 'add a legend', at: 1 }]
      queueHold.value = { reason: 'failed', at: 1 }
      const wrapper = await mount()
      expect(wrapper.find('.wc-queue-paused').text()).toContain('the last turn failed')
      await wrapper.find('.wc-queue-resume').trigger('click')
      expect(resumeQueue).toHaveBeenCalledTimes(1)
    })
  })

  it('Stop hands the queued prompts back to the composer', async () => {
    sending.value = true
    stop.mockReturnValueOnce([{ id: 'q1', text: 'then add a dark theme', at: 1 }])
    const wrapper = await mount()
    await wrapper.find('[aria-label="Stop"]').trigger('click')
    await nextTick()
    expect(wrapper.find('textarea').element.value).toBe('then add a dark theme')
  })

  it('Stop keeps both the stopped prompt and the ones queued behind it, in the order they were typed', async () => {
    let settle!: (v: null) => void
    // send() resolves null for a turn that never reached the thread; the mock's type says it cannot.
    send.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve as unknown as (v: null) => void }))
    stop.mockReturnValueOnce([{ id: 'q1', text: 'also make it bold', at: 1 }])
    const wrapper = await mount()
    await submit(wrapper, 'add the word World')
    sending.value = true
    await nextTick()
    await wrapper.find('[aria-label="Stop"]').trigger('click')
    // The stopped turn produced nothing, so send() resolves empty and its prompt comes back.
    sending.value = false
    settle(null)
    await flushPromises()
    expect(wrapper.find('textarea').element.value).toBe('add the word World\n\nalso make it bold')
  })

  it('Shift+Tab flips plan mode and the badge says so; a plan turn is sent flagged', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.wc-mode').text()).toBe('BUILD')
    await wrapper.find('textarea').trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(setMode).toHaveBeenCalledWith('plan')
    await nextTick()
    expect(wrapper.find('.wc-mode').classes()).toContain('wc-mode--plan')
    await submit(wrapper, 'a tide chart')
    expect(send).toHaveBeenCalledWith('a tide chart', expect.objectContaining({ plan: true }))
  })

  it('"Build it" on a plan leaves plan mode so the build can write; "Adjust" stays in it', async () => {
    mode.value = 'plan'
    messages.value = [
      { id: 'u1', role: 'user', content: 'a tide chart' },
      { id: 'a1', role: 'assistant', content: 'Plan: NOAA tides…', options: ['Build it', 'Adjust'] }
    ]
    const wrapper = await mount()
    const option = (label: string) => wrapper.findAll('.choice-option').find((b) => b.text() === label)!
    await option('Adjust').trigger('click')
    expect(send).toHaveBeenLastCalledWith('Adjust', expect.objectContaining({ plan: true }))
    expect(mode.value).toBe('plan')
    await option('Build it').trigger('click')
    expect(setMode).toHaveBeenCalledWith('build')
    expect(send).toHaveBeenLastCalledWith('Build it', expect.objectContaining({ plan: false }))
  })

  it('runs a slash command instead of sending it as a prompt', async () => {
    const wrapper = await mount()
    await submit(wrapper, '/web')
    expect(send).not.toHaveBeenCalled()
    expect(toggle).toHaveBeenCalledWith('webSearch')
    expect(wrapper.find('textarea').element.value).toBe('')
  })

  it('opens the command palette on "/" and the file palette on "@"', async () => {
    selectedVersion.value = { id: 'v1', code: '', files: [{ path: 'index.js', code: '' }, { path: 'lib/api.js', code: '' }], createdAt: 1 }
    const wrapper = await mount()
    const ta = wrapper.find('textarea')
    await ta.setValue('/co')
    ;(ta.element as HTMLTextAreaElement).setSelectionRange(3, 3)
    await ta.trigger('input')
    expect(wrapper.findAll('.wc-palette-item').some((b) => b.text().startsWith('/compact'))).toBe(true)

    await ta.setValue('edit @lib')
    ;(ta.element as HTMLTextAreaElement).setSelectionRange(9, 9)
    await ta.trigger('input')
    expect(wrapper.findAll('.wc-palette-item').some((b) => b.text().startsWith('@lib/api.js'))).toBe(true)
    await wrapper.find('.wc-palette-item').trigger('click')
    expect((ta.element as HTMLTextAreaElement).value).toContain('@lib/api.js')
  })

  it('sends the @-mentioned files with the turn', async () => {
    selectedVersion.value = { id: 'v1', code: '', files: [{ path: 'index.js', code: '' }, { path: 'lib/api.js', code: '' }], createdAt: 1 }
    const wrapper = await mount()
    await submit(wrapper, 'tidy @lib/api.js please')
    expect(send).toHaveBeenCalledWith('tidy @lib/api.js please', expect.objectContaining({ mentionedFiles: ['lib/api.js'] }))
  })

  it('retry on a failed turn calls chat.retry', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart', turnId: 't1' },
      { id: 'a1', role: 'assistant', content: 'Failed to fetch', error: true, retryable: true, turnId: 't1' }
    ]
    const wrapper = await mount()
    await wrapper.find('[aria-label="Retry"]').trigger('click')
    expect(retry).toHaveBeenCalled()
  })

  it('lists the files a past user turn was sent with', async () => {
    messages.value = [
      {
        id: 'u1',
        role: 'user',
        content: 'copy this layout',
        attachments: [{ id: 'a1', kind: 'image', name: 'screenshot.png', mediaType: 'image/png' }]
      }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('screenshot.png')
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
    expect(wrapper.text()).toContain('3.2s · 340 tokens')
  })

  it('does not present a 120k prompt / cache prefix as the answer’s tokens', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'ok',
        durationMs: 2000,
        usage: { inputTokens: 2_000, outputTokens: 80, cacheReadTokens: 118_000, cacheWriteTokens: 0 }
      }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('2s · 80 tokens')
    expect(wrapper.text()).not.toContain('120k')
  })

  it('falls back to the built version’s usage, and shows nothing on a turn with neither', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'built it', builtVersion: true, versionId: 'v1' },
      { id: 'u2', role: 'user', content: 'again' },
      { id: 'a2', role: 'assistant', content: '' }
    ]
    history.value = [
      { id: 'v1', createdAt: 1, usage: { inputTokens: 800, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 } }
    ]
    const wrapper = await mount()
    const meta = wrapper.findAll('p.tabular-nums')
    // a1 has no durationMs (a pre-timing turn) but its version carries usage; a2 has
    // neither, so it gets no line at all — not an empty one with a stray separator.
    expect(meta).toHaveLength(1)
    expect(meta[0]!.text()).toBe('200 tokens')
  })

  it('shows no meta line while a reply is still streaming', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'streaming…', pending: true, durationMs: 3240 }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('3.2s')
  })

  // ---- "Went well" ----------------------------------------------------------
  describe('like build button', () => {
    it('shows a "Went well" button on a turn that built a version', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'built it', turnId: 't1', builtVersion: true, versionId: 'v1' }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.like-build-btn').exists()).toBe(true)
    })

    it('hides the button on a turn that built no version', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'Which symbol?', options: ['BTC', 'ETH'] }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.like-build-btn').exists()).toBe(false)
    })

    it('hides the button while a reply is still streaming', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'streaming…', pending: true, builtVersion: true, versionId: 'v1' }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.like-build-btn').exists()).toBe(false)
    })

    it('sends this turn\'s ids and flips to a disabled "Thanks!" state on success', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'built it', turnId: 't1', builtVersion: true, versionId: 'v1' }
      ]
      const wrapper = await mount()

      await wrapper.find('button.like-build-btn').trigger('click')
      await new Promise((r) => setTimeout(r))

      expect(likeFetch).toHaveBeenCalledWith('/api/widgets/like', {
        method: 'POST',
        body: { widgetId: 'w1', messageId: 'a1', turnId: 't1', versionId: 'v1' }
      })
      const btn = wrapper.find('button.like-build-btn')
      expect(btn.attributes('disabled')).toBeDefined()
      expect(btn.text()).toContain('Thanks!')
    })

    it('leaves the button clickable and notifies on failure, without marking it liked', async () => {
      likeFetch.mockRejectedValueOnce(new Error('network down'))
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'built it', turnId: 't1', builtVersion: true, versionId: 'v1' }
      ]
      const wrapper = await mount()

      await wrapper.find('button.like-build-btn').trigger('click')
      await new Promise((r) => setTimeout(r))

      expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
      const btn = wrapper.find('button.like-build-btn')
      expect(btn.attributes('disabled')).toBeUndefined()
      expect(btn.text()).not.toContain('Thanks!')
    })
  })

  // ---- "Report this build" ------------------------------------------------
  describe('report build button', () => {
    function reportModal(wrapper: Awaited<ReturnType<typeof mount>>) {
      return wrapper.findComponent({ name: 'WidgetsReportBuildModal' })
    }

    it('shows a Report button under every settled assistant turn', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'done' }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.report-build-btn').exists()).toBe(true)
    })

    it('hides the Report button while a reply is still streaming', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'streaming…', pending: true }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.report-build-btn').exists()).toBe(false)
    })

    it('hides the Report button on the sign-in gate — there is no build yet to report', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: '', error: true, authRequired: true }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.report-build-btn').exists()).toBe(false)
    })

    it('still offers Report on a retryable error card — that is exactly when a user wants to flag it', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'Failed to fetch', error: true, retryable: true }
      ]
      const wrapper = await mount()
      expect(wrapper.find('button.report-build-btn').exists()).toBe(true)
    })

    it('opens the modal with this turn\'s ids and the built version\'s prompt/code', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        {
          id: 'a1',
          role: 'assistant',
          content: 'built it',
          thinking: 'reasoned about it',
          turnId: 't1',
          builtVersion: true,
          versionId: 'v1'
        }
      ]
      history.value = [{ id: 'v1', prompt: 'chart', code: 'export default {}', createdAt: 1 }]
      const wrapper = await mount()

      const modal = reportModal(wrapper)
      expect(modal.props('open')).toBe(false)

      await wrapper.find('button.report-build-btn').trigger('click')

      expect(modal.props()).toMatchObject({
        open: true,
        widgetId: 'w1',
        messageId: 'a1',
        turnId: 't1',
        versionId: 'v1',
        prompt: 'chart',
        code: 'export default {}',
        response: 'built it',
        thinking: 'reasoned about it'
      })
    })

    it('opens the modal with null prompt/code when the turn built no version', async () => {
      messages.value = [
        { id: 'u1', role: 'user', content: 'chart' },
        { id: 'a1', role: 'assistant', content: 'Failed to fetch', error: true, retryable: true }
      ]
      const wrapper = await mount()

      await wrapper.find('button.report-build-btn').trigger('click')

      expect(reportModal(wrapper).props()).toMatchObject({
        open: true,
        versionId: null,
        prompt: null,
        code: null,
        response: 'Failed to fetch'
      })
    })
  })

  // THE LOCKOUT. Send/Stop used to swap on `sending` while the INPUT was disabled by the
  // wider `busy` — so a mirrored background build (a job left 'running' by a failed ack, a
  // dead worker, another device) rendered a disabled Send over a dead textarea: nothing to
  // type into, and nothing to press. The user could not stop the build or start a new turn
  // until the tab was reloaded.
  it('offers Stop — not a dead Send — while a detached build holds the composer', async () => {
    const wrapper = await mount()
    backgroundBuilding.value = true
    await nextTick()
    await nextTick()

    expect(wrapper.find('[aria-label="Stop"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Send"]').exists()).toBe(false)

    await wrapper.find('[aria-label="Stop"]').trigger('click')
    expect(stop).toHaveBeenCalled()
  })

  // Auto-titling is cosmetic and fire-and-forget, but `naming` used to be part of `busy`
  // and is cleared only by that promise settling. A title request whose socket died left
  // the composer disabled for the rest of the session — with no Stop, because `sending`
  // was false. It only runs on a widget's FIRST message, which is where the builder was
  // reported to freeze.
  it('never lets a hung auto-title lock the composer', async () => {
    isFirstPrompt.value = true
    // A title request that never comes back.
    generateTitle.mockImplementation(() => new Promise(() => {}) as never)
    const wrapper = await mount({ widgetTitle: 'Widget 1' })
    await submit(wrapper, 'btc candlestick chart')
    await nextTick()

    expect(generateTitle).toHaveBeenCalled()
    // The turn itself is over (`sending` is false), so the composer is the user's again.
    expect(wrapper.find('textarea').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[aria-label="Send"]').exists()).toBe(true)
  })

  // send() has guards that refuse a turn before appending anything (a read-only compiled
  // copy, a job already running). The draft is cleared up front, so those refusals used to
  // eat the user's message: no bubble, no error, no text — indistinguishable from a freeze.
  it('gives the typed message back when the turn is refused before it starts', async () => {
    send.mockResolvedValue(null as never)
    const wrapper = await mount()
    await submit(wrapper, 'a chart of nothing')
    await nextTick()

    expect(send).toHaveBeenCalledWith('a chart of nothing', expect.anything())
    expect(wrapper.find('textarea').element.value).toBe('a chart of nothing')
  })

  // ---- Version timeline ---------------------------------------------------
  // The version record lives in a per-instance ref that starts EMPTY, and this
  // panel's instance is not the one PromptPanel refreshes. Without a read on mount
  // the rail was invisible on every widget you had already built — it only appeared
  // after a build or a store ping filled `history` later in the session.
  it('reads the version history on mount, not just when a build lands', async () => {
    await mount()
    expect(refresh).toHaveBeenCalled()
  })

  it('shows the version rail only once the widget has versions', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.version-rail-stub').exists()).toBe(false)

    history.value = [{ id: 'v1', prompt: 'chart', code: '', createdAt: 1 }]
    await nextTick()
    expect(wrapper.find('.version-rail-stub').exists()).toBe(true)
  })

  it('hides its own rail when the host already draws the shared one', async () => {
    history.value = [{ id: 'v1', prompt: 'chart', code: '', createdAt: 1 }]
    const wrapper = await mount({ hideRail: true })
    expect(wrapper.find('.version-rail-stub').exists()).toBe(false)
  })

  it('still publishes jumpable ids for the host-owned rail', async () => {
    messages.value = [
      { id: 'm2', role: 'assistant', content: 'built it', builtVersion: true, versionId: 'v2' }
    ]
    history.value = [{ id: 'v2', prompt: 'chart', code: '', createdAt: 2 }]
    const wrapper = await mount({ hideRail: true })
    expect(wrapper.emitted('update:jumpableIds')?.at(-1)?.[0]).toEqual(['v2'])
  })

  // Picking a version moves the builder's READING head — the Code and Wires tabs
  // follow it — and leaves both the conversation and the RUNNING widget alone.
  // It used to restore, so reading an older commit rebuilt a widget that may have been
  // on screen in front of someone. What to run is asked once, on the way back to the
  // Widget tab (WidgetsVersionRunPrompt).
  it('shows the picked version in the builder without swapping what the widget runs', async () => {
    record.value = { activeVersionId: 'v2' }
    history.value = [
      { id: 'v2', prompt: 'newer', code: '', createdAt: 2 },
      { id: 'v1', prompt: 'older', code: '', createdAt: 1 }
    ]
    const wrapper = await mount()

    // The stub emits the FIRST entry's id, so aim it at a non-active version.
    history.value = [{ id: 'v1', prompt: 'older', code: '', createdAt: 1 }]
    await nextTick()
    await wrapper.find('.rail-select').trigger('click')
    await nextTick()

    expect(select).toHaveBeenCalledWith('v1')
    expect(restore).not.toHaveBeenCalled()
  })

  // Local history is pruned, so a rail node can outlive the version it points at.
  // Parking the reading head on a version with no code would leave every tab showing
  // the running one while the rail claimed otherwise.
  it('refuses to move the reading head onto a version that is gone', async () => {
    record.value = { activeVersionId: 'v2' }
    history.value = [{ id: 'v2', prompt: 'newer', code: '', createdAt: 2 }]
    const wrapper = await mount()

    await wrapper.find('.rail-select-gone').trigger('click')
    await nextTick()

    expect(select).not.toHaveBeenCalled()
  })

  // ---- Jumping from the rail back into the conversation --------------------
  // The rail may only offer a jump it can honour: the viewer has to own the thread,
  // and the turn that produced the version has to still be in it.
  it('marks a version jumpable only when this thread built it', async () => {
    messages.value = [
      { id: 'm1', role: 'user', content: 'chart' },
      { id: 'm2', role: 'assistant', content: 'built it', builtVersion: true, versionId: 'v2' }
    ]
    history.value = [
      { id: 'v2', prompt: 'chart', code: '', createdAt: 2 },
      // Never built here — no message carries it (pruned thread / installed copy).
      { id: 'v1', prompt: 'older', code: '', createdAt: 1 }
    ]
    const wrapper = await mount()

    expect(wrapper.find('.version-rail-stub').attributes('data-jumpable')).toBe('v2')
  })

  // An installed widget arrives carrying someone else's versions and never their
  // chat, so nothing in this thread can be the turn that built them.
  it('offers no jump when the history was committed by another account', async () => {
    messages.value = [{ id: 'm2', role: 'assistant', content: 'built it', versionId: 'v2' }]
    history.value = [
      { id: 'v2', prompt: 'chart', code: '', createdAt: 2, provenance: { origin: 'ai', authorId: 'someone-else' } }
    ]
    const wrapper = await mount()

    expect(wrapper.find('.version-rail-stub').attributes('data-jumpable')).toBe('')
  })

  // Versions with no stamp at all predate provenance or were committed with no
  // account (privacy mode, signed out) — local either way, so they stay the user's.
  it('still offers the jump for unattributed versions', async () => {
    userId.value = null
    messages.value = [{ id: 'm2', role: 'assistant', content: 'built it', versionId: 'v2' }]
    history.value = [{ id: 'v2', prompt: 'chart', code: '', createdAt: 2 }]
    const wrapper = await mount()

    expect(wrapper.find('.version-rail-stub').attributes('data-jumpable')).toBe('v2')
  })

  // The jump answers "show me this version" in the CONVERSATION and moves the
  // builder's reading head onto it. What it must NOT do is swap the code the widget
  // is running — that belongs to the "Built …" chip on the message it lands you at.
  it('flashes the build message on a jump without changing what the widget runs', async () => {
    record.value = { activeVersionId: 'v1' }
    messages.value = [
      { id: 'm1', role: 'user', content: 'chart' },
      { id: 'm2', role: 'assistant', content: 'built it', builtVersion: true, versionId: 'v2' }
    ]
    history.value = [{ id: 'v2', prompt: 'chart', code: '', createdAt: 2 }]
    const wrapper = await mount()

    await wrapper.find('.rail-jump').trigger('click')
    await nextTick()
    await nextTick()

    expect(restore).not.toHaveBeenCalled()
    expect(select).toHaveBeenCalledWith('v2')
    expect(wrapper.find('[data-message-id="m2"]').classes()).toContain('message-flash')
    expect(wrapper.find('[data-message-id="m1"]').classes()).not.toContain('message-flash')
  })

  // The rail only offers a jump it believes in, but the thread can change under it —
  // a version whose message has gone still has to do something useful.
  it('falls back to showing the version when its build message is gone', async () => {
    record.value = { activeVersionId: 'v1' }
    messages.value = []
    history.value = [{ id: 'v2', prompt: 'chart', code: '', createdAt: 2 }]
    const wrapper = await mount()

    await wrapper.find('.rail-jump').trigger('click')
    await nextTick()

    expect(select).toHaveBeenCalledWith('v2')
    expect(restore).not.toHaveBeenCalled()
  })
})

// Every builder turn re-sends the whole thread on top of the capability cards and the
// current module, so a long conversation quietly raises the price of each new question.
// The ring says how full the next request is; the pill folds the older turns away.
describe('PromptChat context meter and compaction', () => {
  const longThread = () =>
    Array.from({ length: 8 }, (_, i) =>
      i % 2 === 0
        ? { id: `u${i}`, role: 'user', content: `q${i}` }
        : { id: `a${i}`, role: 'assistant', content: `a${i}` }
    )

  const compactBtn = (w: Awaited<ReturnType<typeof mount>>) =>
    w.find('button.context-compact[aria-label="Compact"]')

  it('hides Compact while the thread is still cheap to re-send', async () => {
    messages.value = longThread()
    contextRatio.value = 0.1
    const wrapper = await mount()
    expect(compactBtn(wrapper).exists()).toBe(false)
  })

  it('offers Compact from a quarter of the budget — long before it is a problem', async () => {
    messages.value = longThread()
    contextRatio.value = 0.3
    const wrapper = await mount()
    expect(compactBtn(wrapper).exists()).toBe(true)
    // And it sits with the meter it explains.
    expect(wrapper.find('.context-badge').exists()).toBe(true)
  })

  it('reads the fill as a percentage in the ring', async () => {
    messages.value = longThread()
    contextRatio.value = 0.3
    const wrapper = await mount()
    expect(wrapper.find('.context-badge-level').text()).toBe('30')
  })

  it('folds the conversation when it is pressed', async () => {
    messages.value = longThread()
    contextRatio.value = 0.8
    const wrapper = await mount()
    await compactBtn(wrapper).trigger('click')
    expect(compactContext).toHaveBeenCalledTimes(1)
  })

  it('offers no fold at all mid-build — the thread is being written', async () => {
    messages.value = longThread()
    contextRatio.value = 0.8
    sending.value = true
    const wrapper = await mount()
    // The fold is disabled while a turn runs — the thread is being written.
    expect(compactBtn(wrapper).attributes('disabled')).toBeDefined()
    await compactBtn(wrapper).trigger('click')
    expect(compactContext).not.toHaveBeenCalled()
  })

  it('warns on the ring at 75% and escalates at 95%, where the next send folds it', async () => {
    messages.value = longThread()

    contextRatio.value = 0.5 // the fold is offered here, but nothing is wrong yet
    expect((await mount()).find('.context-badge').classes()).not.toContain('is-warning')

    contextRatio.value = 0.8
    expect((await mount()).find('.context-badge').classes()).toContain('is-warning')

    contextRatio.value = 0.98
    const critical = await mount()
    expect(critical.find('.context-badge').classes()).toContain('is-critical')
    expect(critical.find('.context-badge').classes()).not.toContain('is-warning')
  })

  it('shows no meter on a conversation that has not started', async () => {
    messages.value = []
    const wrapper = await mount()
    expect(wrapper.find('.context-badge').exists()).toBe(false)
  })

  it('renders compacted history as a card, with its summary collapsed', async () => {
    messages.value = [
      {
        id: 's1',
        role: 'user',
        content: 'The user wants BTC candles from binance, dark theme, no volume bars.',
        summary: { droppedMessages: 12, tokensBefore: 180_000, tokensAfter: 4_000, at: 1 }
      },
      { id: 'u9', role: 'user', content: 'carry on' }
    ]
    const wrapper = await mount()
    const card = wrapper.find('.chat-compacted')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('Compacted 12 earlier messages')
    expect(card.text()).toContain('180k')
    expect(card.text()).toContain('4k')
    // Collapsed by default — the point of folding is not to read it back.
    expect(card.text()).not.toContain('dark theme')

    await card.find('button').trigger('click')
    expect(wrapper.find('.chat-compacted').text()).toContain('dark theme')
  })

  it('never renders a folded turn as something the user typed', async () => {
    messages.value = [
      {
        id: 's1',
        role: 'user',
        content: 'earlier work',
        summary: { droppedMessages: 4, tokensBefore: 10, tokensAfter: 2, at: 1 }
      }
    ]
    const wrapper = await mount()
    // The user-bubble branch is `v-else-if`, so a summary can never take it.
    expect(wrapper.find('.chat-bubble--user').exists()).toBe(false)
  })

  // ---- Jump to latest ------------------------------------------------------
  // The thread used to paint from the top on every remount (hydrate filled a
  // scroller that nobody had scrolled), and there was no way back once you
  // read up the history. The pill is the way back; hydrate lands on the tail.
  it('hides the jump-to-latest pill while the reader is on the latest turn', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'done' }
    ]
    const wrapper = await mount()
    expect(wrapper.find('[aria-label="Latest"]').exists()).toBe(false)
  })

  it('shows the jump-to-latest pill after the reader scrolls up, and clicking it returns to the tail', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: 'done' }
    ]
    const wrapper = await mount()
    const thread = wrapper.find('.chat-thread')
    const el = thread.element as HTMLElement
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 200 })
    el.scrollTop = 0
    await thread.trigger('scroll')
    await nextTick()

    const jump = wrapper.find('[aria-label="Latest"]')
    expect(jump.exists()).toBe(true)

    const scrollTo = vi.fn()
    el.scrollTo = scrollTo
    await jump.trigger('click')
    await nextTick()
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
  })
})
