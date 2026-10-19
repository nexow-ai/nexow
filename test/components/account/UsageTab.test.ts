// Account → Usage: the AI accounting history, split by feature area. It only
// reads — the AI composables record — so what it owes the user is an accurate
// slice: the totals, the credit cost, the charts and the row list must all
// describe THE SAME events, or a "widgets" total that quietly includes bot spend
// makes the whole ledger untrustworthy.
//
// The other deliberate behaviour is the credit card at the top: it stays hidden
// until the balance loads, so a BYOK or anonymous user — who never spends credits
// — is never shown a scary zero.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import UsageTab from '~/components/account/UsageTab.vue'
import type { UsageEvent } from '~/account/usageDb'

interface UsageState {
  events: Ref<UsageEvent[]>
  loaded: Ref<boolean>
  creditsLoaded: Ref<boolean>
  available: Ref<number>
  held: Ref<number>
  plan: Ref<string>
  load: ReturnType<typeof vi.fn>
  loadCredits: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { load: vi.fn(async () => {}), loadCredits: vi.fn(async () => {}) } as unknown as UsageState
}))
state.events = ref<UsageEvent[]>([])
state.loaded = ref(true)
state.creditsLoaded = ref(true)
state.available = ref(50_000)
state.held = ref(0)
state.plan = ref('free')

mockNuxtImport('useUsage', () => () => ({
  events: state.events,
  loaded: state.loaded,
  load: state.load
}))
vi.mock('~/composables/account/useCredits', () => ({
  useCredits: () => ({
    loaded: state.creditsLoaded,
    available: state.available,
    held: state.held,
    plan: state.plan,
    load: state.loadCredits
  })
}))

function event(over: Partial<UsageEvent> = {}): UsageEvent {
  return {
    id: `e${Math.random()}`,
    kind: 'widget',
    label: 'BTC chart',
    model: 'claude-opus-4-8',
    time: Date.UTC(2026, 7, 1, 10),
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, cacheWriteTokens: 100 },
    ...over
  } as UsageEvent
}

beforeEach(() => {
  state.events.value = []
  state.loaded.value = true
  state.creditsLoaded.value = true
  state.available.value = 50_000
  state.held.value = 0
  state.plan.value = 'free'
  vi.clearAllMocks()
})

const mount = () =>
  mountSuspended(UsageTab, {
    global: { stubs: { AccountUsageCharts: true, AccountBuyCreditsModal: true } }
  })

const charts = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'AccountUsageCharts' })
const tabs = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'UiSegmentedControl' })
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('.mb-1.rounded-md.border-default')

/** Switch the area sub-tab. */
async function pickArea(w: Awaited<ReturnType<typeof mount>>, area: string) {
  tabs(w).vm.$emit('update:modelValue', area)
  await w.vm.$nextTick()
}

describe('UsageTab', () => {
  it('loads the ledger and the balance when it opens', async () => {
    await mount()

    expect(state.load).toHaveBeenCalled()
    expect(state.loadCredits).toHaveBeenCalled()
  })

  describe('the credit card', () => {
    it('shows the balance and the plan', async () => {
      state.plan.value = 'supporter'
      const wrapper = await mount()

      expect(wrapper.text()).toContain('50k')
      expect(wrapper.text()).toContain('available')
      expect(wrapper.text()).toContain('Lite')
    })

    // A BYOK or anonymous user never spends credits; a zero balance would invent
    // a problem they do not have.
    it('stays hidden until the balance has actually loaded', async () => {
      state.creditsLoaded.value = false
      const wrapper = await mount()

      expect(wrapper.find('.credits-card').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('available')
    })

    it('calls out credits reserved against work in flight', async () => {
      state.held.value = 2_000
      const wrapper = await mount()

      expect(wrapper.text()).toContain('2k')
    })

    it('opens the top-up dialog', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Buy credits'))!.trigger('click')

      expect(wrapper.findComponent({ name: 'AccountBuyCreditsModal' }).props('open')).toBe(true)
    })
  })

  describe('slicing by area', () => {
    beforeEach(() => {
      state.events.value = [
        event({ kind: 'widget', label: 'W' }),
        event({ kind: 'link', label: 'L' }),
        event({ kind: 'title', label: 'T' }),
        // The pre-conversion rows and a deployed backend's AI call share one tab.
        event({ kind: 'bot', label: 'B' }),
        event({ kind: 'agent', label: 'A' }),
        event({ kind: 'widget-app', label: 'WA' }),
        event({ kind: 'copilot', label: 'C' })
      ]
    })

    it('opens on Widgets', async () => {
      const wrapper = await mount()

      expect(tabs(wrapper).props('modelValue')).toBe('widgets')
    })

    // Widgets rolls up three accounting kinds; splitting them into three tabs
    // would fragment the one number a creator actually wants.
    it('rolls links and titles into Widgets', async () => {
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(3)
      expect(wrapper.text()).toContain('3 generations')
    })

    it.each([
      ['backends', 3],
      ['copilot', 1]
    ])('shows only %s spend on its own tab', async (area, count) => {
      const wrapper = await mount()
      await pickArea(wrapper, area)

      expect(rows(wrapper)).toHaveLength(count)
      expect(wrapper.text()).toContain(count === 1 ? '1 generation' : `${count} generations`)
    })

    // Totals, credits, charts and rows all have to describe the same slice, or a
    // "widgets" total silently including bot spend makes the ledger a lie.
    it('feeds the charts exactly the slice the totals describe', async () => {
      const wrapper = await mount()
      expect((charts(wrapper).props('events') as UsageEvent[])).toHaveLength(3)

      await pickArea(wrapper, 'backends')
      expect((charts(wrapper).props('events') as UsageEvent[])).toHaveLength(3)
    })

    // Each area's empty state names what would show up there, so a blank tab is
    // not mistaken for a loading one.
    it.each([
      ['widgets', 'widget, wire and title generations'],
      ['backends', 'your deployed widget backends'],
      ['copilot', 'your Copilot chats']
    ])('explains an empty %s tab in its own terms', async (area, text) => {
      state.events.value = []
      const wrapper = await mount()
      await pickArea(wrapper, area)

      expect(wrapper.text()).toContain(text)
    })

    // Before the ledger loads there is nothing to say; "no usage yet" would be a
    // claim rather than a fact.
    it('says nothing about emptiness until the ledger has loaded', async () => {
      state.loaded.value = false
      state.events.value = []
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('No AI usage yet')
    })
  })

  describe('the totals', () => {
    it('sums input, output and cache across the slice', async () => {
      state.events.value = [
        event({ usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 200, cacheWriteTokens: 100 } }),
        event({ usage: { inputTokens: 3000, outputTokens: 1500, cacheReadTokens: 800, cacheWriteTokens: 400 } })
      ]
      const wrapper = await mount()
      const totals = wrapper.findAll('.text-sm.font-semibold').map(el => el.text())

      // 4k input, 2k output, 1.5k cache (read + write folded into one figure).
      expect(totals[0]).toBe('4k')
      expect(totals[1]).toBe('2k')
      expect(totals[2]).toBe('1.5k')
    })

    // Cache reads and writes are priced differently but the user thinks of them
    // as one thing; showing them apart would be accounting, not information.
    it('folds cache reads and writes into one figure', async () => {
      state.events.value = [
        event({ usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 600, cacheWriteTokens: 400 } })
      ]
      const wrapper = await mount()

      expect(wrapper.findAll('.text-sm.font-semibold')[2]!.text()).toBe('1k')
    })

    it('shows what the slice cost in credits', async () => {
      state.events.value = [event()]
      const wrapper = await mount()

      expect(wrapper.text()).toMatch(/credits used/)
    })

    // A pluralised "1 generations" reads as a bug in a page about accuracy.
    it('counts generations in the singular when there is one', async () => {
      state.events.value = [event()]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('1 generation')
      expect(wrapper.text()).not.toContain('1 generations')
    })
  })

  describe('an event row', () => {
    it('names what was generated, by which model, and when', async () => {
      state.events.value = [event({ label: 'BTC candles', model: 'claude-opus-4-8' })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('BTC candles')
      expect(rows(wrapper)[0]!.text()).toContain('Widget')
      expect(rows(wrapper)[0]!.text()).toMatch(/opus/i)
    })

    it('breaks the row down into input, output and cache', async () => {
      state.events.value = [event()]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain('Input')
      expect(rows(wrapper)[0]!.text()).toContain('Output')
      expect(rows(wrapper)[0]!.text()).toContain('Cache')
    })

    // A run that never touched the cache should not carry an empty cache figure.
    it('omits cache from a row that used none', async () => {
      state.events.value = [
        event({ usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } })
      ]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).not.toContain('Cache')
    })

    it('prices each row in credits', async () => {
      state.events.value = [event()]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.find('.credit-pill').text()).toMatch(/cr$/)
    })

    it.each([
      ['widget', 'Widget'],
      ['link', 'Wire'],
      ['title', 'Title']
    ])('labels a %s row', async (kind, label) => {
      state.events.value = [event({ kind: kind as UsageEvent['kind'] })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.text()).toContain(label)
    })
  })
})
