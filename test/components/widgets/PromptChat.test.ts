import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, nextTick, ref } from 'vue'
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
// Moving the READING head. Distinct from restore(): the rail no longer swaps the code
// a live widget is running just because you looked at an older commit.
const select = vi.fn()
const selectedVersion = ref<any>(null)
const generateTitle = vi.fn(async () => 'BTC Candles')
const stop = vi.fn()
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

// Composer context: the connections pinned to this conversation and the files
// staged on the next turn. Both are per-widget stores of their own, mocked here so
// the component test drives them directly instead of through localStorage + a
// FileReader.
const prefs = ref<any>({ reasoningLevel: 'fast', webSearch: false, venueIds: [] })
const toggleVenue = vi.fn((id: string) => {
  const list = prefs.value.venueIds as string[]
  prefs.value = { ...prefs.value, venueIds: list.includes(id) ? list.filter((v) => v !== id) : [...list, id] }
})
const toggle = vi.fn((key: 'webSearch' | 'turbo') => {
  prefs.value = { ...prefs.value, [key]: !prefs.value[key] }
})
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
  useWidgetChatPrefs: vi.fn(() => ({
    prefs,
    toggle,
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
    compactContext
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
  messages.value = []
  sending.value = false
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
  prefs.value = { reasoningLevel: 'fast', webSearch: false, venueIds: [] }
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

  // Turbo runs builds on Opus 5.5 in fast mode — premium-priced, so it must read as
  // off unless the widget opted in, and the button must actually flip it.
  describe('the Turbo toggle', () => {
    it('is off unless the widget opted in, and flips the preference', async () => {
      prefs.value = { reasoningLevel: 'balanced', webSearch: false, turbo: false, venueIds: [] }
      const wrapper = await mount()
      const button = wrapper.find('button[aria-label="Turbo"]')
      expect(button.attributes('aria-pressed')).toBe('false')
      await button.trigger('click')
      expect(toggle).toHaveBeenCalledWith('turbo')
      expect(prefs.value.turbo).toBe(true)
    })
  })

  describe('the Reasoning toggle', () => {
    it('sits after Web in the toolbar, before Turbo', async () => {
      const wrapper = await mount()
      const labels = wrapper.findAll('.composer-toggle').map((b) => b.attributes('aria-label'))
      expect(labels).toEqual(['Web', 'Reasoning', 'Turbo'])
    })

    it('reflects off (Fast) and on (anything else) in its pressed state', async () => {
      prefs.value = { reasoningLevel: 'fast', webSearch: false, venueIds: [] }
      const off = await mount()
      expect(off.find('button[aria-label="Reasoning"]').attributes('aria-pressed')).toBe('false')

      prefs.value = { reasoningLevel: 'balanced', webSearch: false, venueIds: [] }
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

  // Mid-build the composer folds to what the turn carries plus the way out of it.
  it('while sending, keeps the context chips but drops every control except Stop', async () => {
    prefs.value = { reasoningLevel: 'fast', webSearch: false, venueIds: ['binance'] }
    stagedAttachments.value = [{ id: 'f1', kind: 'pdf', name: 'spec.pdf', mediaType: 'application/pdf', data: 'AAA' }]
    sending.value = true
    const wrapper = await mount()

    expect(wrapper.findAll('.context-chip')).toHaveLength(2)
    // No unpin/remove affordances either — the turn already carries them.
    expect(wrapper.find('.context-chip-x').exists()).toBe(false)
    expect(wrapper.find('button.composer-plus').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Web"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Reasoning"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Stop"]').exists()).toBe(true)
    // Tips and the textarea itself fold away — the stage + Stop stay.
    expect(wrapper.find('.composer-input--folded').exists()).toBe(true)
    // No second busy mark down here: the stage above carries the live status.
    expect(wrapper.text()).not.toContain('Crafting')
    expect(wrapper.text()).not.toContain('Design a trend analysis dashboard')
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

  // ---- The composer while a turn runs ------------------------------------
  // It used to fold away to the bare Stop row, hiding the build. It now GROWS
  // into the live code stage instead; these lock in the direction of travel.
  it('grows the composer into the build stage while a turn runs', async () => {
    const wrapper = await mount()
    const box = () => wrapper.find('.composer-box')
    const restingHeight = Number.parseFloat(box().attributes('style')!.match(/height:\s*([\d.]+)px/)![1]!)
    expect(wrapper.find('.code-stage-stub').exists()).toBe(false)

    sending.value = true
    await nextTick()
    await nextTick()

    const busyHeight = Number.parseFloat(box().attributes('style')!.match(/height:\s*([\d.]+)px/)![1]!)
    expect(busyHeight).toBeGreaterThan(restingHeight)
    expect(box().classes()).toContain('composer-box--building')
    expect(wrapper.find('.code-stage-stub').exists()).toBe(true)
  })

  it('settles the composer back and drops the stage when the turn ends', async () => {
    const wrapper = await mount()
    const box = () => wrapper.find('.composer-box')
    const restingHeight = Number.parseFloat(box().attributes('style')!.match(/height:\s*([\d.]+)px/)![1]!)

    sending.value = true
    await nextTick()
    await nextTick()
    sending.value = false
    await nextTick()
    await nextTick()

    const settledHeight = Number.parseFloat(box().attributes('style')!.match(/height:\s*([\d.]+)px/)![1]!)
    expect(settledHeight).toBe(restingHeight)
    expect(wrapper.find('.code-stage-stub').exists()).toBe(false)
    expect(box().classes()).not.toContain('composer-box--building')
  })

  it('shows the stage for a detached background build too', async () => {
    const wrapper = await mount()
    backgroundBuilding.value = true
    await nextTick()
    await nextTick()
    expect(wrapper.find('.code-stage-stub').exists()).toBe(true)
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
    expect(wrapper.find('.composer-input--folded').exists()).toBe(false)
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

    expect(send).toHaveBeenCalledWith('a chart of nothing')
    expect(wrapper.find('textarea').element.value).toBe('a chart of nothing')
  })

  // The stage used to be a fixed slice of the panel: the code was there, but you
  // couldn't give it more room (or less) without waiting for the build to end.
  it('keeps the resize handle live mid-build and resizes the stage with it', async () => {
    const wrapper = await mount()
    const box = () => wrapper.find('.composer-box')
    const height = () =>
      Number.parseFloat(box().attributes('style')!.match(/height:\s*([\d.]+)px/)![1]!)

    sending.value = true
    await nextTick()
    await nextTick()

    const handle = wrapper.find('[role="separator"]')
    expect(handle.exists()).toBe(true)
    expect(handle.attributes('aria-label')).toBe('Resize build view')

    const before = height()
    await handle.trigger('pointerdown', { clientY: 300 })
    // Dragging DOWN pushes the stage back to a glance. (Up is what gives it more
    // room, but a headless panel measures 0 tall, so the stage opens already at its
    // ceiling and only has slack downwards.)
    window.dispatchEvent(new PointerEvent('pointermove', { clientY: 340 }))
    await nextTick()
    expect(height()).toBe(before - 40)

    window.dispatchEvent(new PointerEvent('pointerup', { clientY: 340 }))
    await nextTick()

    // Resizing the stage must not resize the prompt box the run settles back into.
    sending.value = false
    await nextTick()
    await nextTick()
    expect(height()).toBe(160)
  })

  // ---- A widget box is resized by hand, down to a few rows ------------------
  // The composer's height is a durable preference and the panel's is whatever the
  // user dragged the box to, so the two have to negotiate: a 160px prompt in a 190px
  // panel used to leave the conversation with no room at all — the thread the
  // composer exists to continue was pushed off screen by the composer itself.
  describe('in a box too short for its own composer', () => {
    /** jsdom measures every element as zero-height, and every clamp here is keyed to
     *  the panel's measured height — so a short box has to be faked. */
    function withPanelHeight(px: number) {
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>
      const original = Object.getOwnPropertyDescriptor(proto, 'clientHeight')
      Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => px })
      return () => {
        if (original) Object.defineProperty(proto, 'clientHeight', original)
        else delete proto.clientHeight
      }
    }

    const heightOf = (wrapper: any) =>
      Number.parseFloat(wrapper.find('.composer-box').attributes('style')!.match(/height:\s*([\d.]+)px/)![1]!)

    it('caps the resting composer so the conversation keeps its floor', async () => {
      const restore = withPanelHeight(190)
      try {
        const wrapper = await mount()
        // 45% of the panel — not the 160px resting default, which was most of it.
        expect(heightOf(wrapper)).toBe(86)
      } finally {
        restore()
      }
    })

    // The stage used to take "everything but 92px", i.e. ~80% of any normal panel —
    // a mostly empty pane (nothing is written for the first seconds) on top of two
    // surviving lines of conversation.
    it('gives the build stage half the panel, not all of it', async () => {
      const restore = withPanelHeight(430)
      try {
        const wrapper = await mount()
        sending.value = true
        await nextTick()
        await nextTick()

        expect(heightOf(wrapper)).toBe(215)
      } finally {
        restore()
      }
    })

    // Caught in the running app: dragged narrow, the toolbar wraps its controls onto
    // two or three lines and becomes taller than the whole panel. The composer sized
    // itself from that (toolbar + a line of text) and hung out through the bottom of
    // the widget, send button and all. Chrome (column gap + resize pad) is reserved
    // too — a composer that "fit" 116 − 48 still sat a gap below the fold.
    it('never grows past the panel, even when the toolbar alone is taller than it', async () => {
      const proto = HTMLElement.prototype as unknown as Record<string, unknown>
      const originalOffset = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
      Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => 104 })
      const restore = withPanelHeight(116)
      try {
        const wrapper = await mount()
        // 116 − 48 thread − 10 chrome (short-panel gap + handle). NOT 148 (toolbar + text).
        expect(heightOf(wrapper)).toBe(58)
      } finally {
        restore()
        if (originalOffset) Object.defineProperty(proto, 'offsetHeight', originalOffset)
        else delete proto.offsetHeight
      }
    })

    it('lets a short column scroll to the composer instead of clipping it', async () => {
      const restore = withPanelHeight(90)
      try {
        const wrapper = await mount()
        expect(wrapper.find('.chat-col').classes()).toContain('overflow-y-auto')
        // 90 − 10 chrome. The thread collapses rather than pushing the send row off-box.
        expect(heightOf(wrapper)).toBeLessThanOrEqual(80)
      } finally {
        restore()
      }
    })

    it('keeps the build stage inside the box it is running in', async () => {
      const restore = withPanelHeight(190)
      try {
        const wrapper = await mount()
        sending.value = true
        await nextTick()
        await nextTick()

        expect(wrapper.find('.code-stage-stub').exists()).toBe(true)
        expect(heightOf(wrapper)).toBeLessThanOrEqual(142)
      } finally {
        restore()
      }
    })
  })

  // The composer grows into the build stage, which carries the status, the reasoning,
  // the reference chips and the code. The bubble showing the same run a second time —
  // clipped differently, scrolling separately — read as two runs at once.
  it('leaves the running turn’s detail to the stage and keeps the bubble to one line', async () => {
    messages.value = [
      { id: 'u1', role: 'user', content: 'chart' },
      { id: 'a1', role: 'assistant', content: '', pending: true }
    ]
    sending.value = true
    const wrapper = await mount()

    const activity = wrapper.find('widgets-generation-activity-stub')
    expect(activity.exists()).toBe(true)
    expect(activity.attributes('compact')).toBeDefined()
    expect(wrapper.find('.code-stage-stub').exists()).toBe(true)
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
    // The toolbar row itself is hidden while a turn runs, so there is nothing to press
    // — a stronger guarantee than a disabled button, and the Stop control takes its place.
    expect(compactBtn(wrapper).exists()).toBe(false)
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
