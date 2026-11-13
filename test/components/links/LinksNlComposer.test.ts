// The natural-language composer: one sentence in, a resolved plan out. It resolves
// only — it must never generate anything itself, because the parent owns the
// (expensive) codegen and its Stop button. What is worth holding here:
//
//   * IT SENDS THE WHOLE INVENTORY. The planner can only pick an id it was shown,
//     so a request that forgets the sources list silently loses the ability to
//     answer "use my price bot".
//   * A REFUSAL IS SHOWN, NOT SWALLOWED. An 'unsupported' plan carries the reason
//     the user needs in order to rephrase; emitting nothing would look like a hang.
//   * THE BOX IS ONLY CLEARED ON SUCCESS. A refused or failed attempt must leave
//     the sentence in place to edit.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LinksNlComposer from '~/components/links/LinksNlComposer.vue'
import type { LinkPlan, LinkPlanInput } from '~/codegen/linkPlanContract'

const WIDGETS = [{ id: 'w2', title: 'Chart', scope: 'screen', summary: 'Candles' }]
const SOURCES = [{ kind: 'bot' as const, id: 'bot-1', title: 'Price Alert', scope: 'ready' }]

const widgetsRef = ref<typeof WIDGETS>([])
const sourcesRef = ref<typeof SOURCES>([])
const describeWidgets = vi.fn(async () => widgetsRef.value)
const describeSources = vi.fn(() => sourcesRef.value)
const loadInventory = vi.fn(async () => {})
vi.mock('~/composables/links/useLinkInventory', () => ({
  useLinkInventory: () => ({
    widgets: widgetsRef,
    sources: sourcesRef,
    load: loadInventory,
    describeWidgets,
    describeSources
  })
}))

const planning = ref(false)
const planError = ref<string | null>(null)
const plan = vi.fn<(input: LinkPlanInput) => Promise<LinkPlan | null>>()
vi.mock('~/composables/codegen/useLinkPlanAI', () => ({
  useLinkPlanAI: () => ({ planning, error: planError, plan, abort: vi.fn() })
}))

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => ({
    widgetId: 'w1',
    versions: [{ id: 'v1', prompt: 'a watchlist of tickers', code: '', createdAt: 0 }],
    activeVersionId: 'v1'
  }))
}))

function mount() {
  return mountSuspended(LinksNlComposer, { props: { widgetId: 'w1', widgetTitle: 'Watchlist' } })
}

async function submit(wrapper: Awaited<ReturnType<typeof mount>>, text: string) {
  await wrapper.find('textarea').setValue(text)
  await wrapper.findComponent({ name: 'UButton' }).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  planning.value = false
  planError.value = null
  widgetsRef.value = [...WIDGETS]
  sourcesRef.value = [...SOURCES]
  vi.clearAllMocks()
})

describe('LinksNlComposer', () => {
  it('sends the request, this widget and the full inventory to the planner', async () => {
    plan.mockResolvedValue({ action: 'unsupported', reason: 'nope' })
    const wrapper = await mount()
    await submit(wrapper, 'link this to the chart')

    expect(plan).toHaveBeenCalledWith({
      request: 'link this to the chart',
      self: { id: 'w1', title: 'Watchlist', summary: 'a watchlist of tickers' },
      widgets: WIDGETS,
      sources: SOURCES
    })
  })

  it('emits a resolved link plan and clears the box', async () => {
    const resolved: LinkPlan = {
      action: 'link',
      targetWidgetId: 'w2',
      bidirectional: false,
      title: 'Load symbol',
      instruction: 'Forward the selected symbol to the chart.'
    }
    plan.mockResolvedValue(resolved)
    const wrapper = await mount()
    await submit(wrapper, 'load the symbol in the chart')

    expect(wrapper.emitted('link')).toEqual([[resolved]])
    expect(wrapper.emitted('attach')).toBeUndefined()
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('')
  })

  it('emits a resolved attach plan', async () => {
    const resolved: LinkPlan = {
      action: 'attach',
      sources: [{ kind: 'bot', id: 'bot-1' }],
      instruction: 'React to the price alert.'
    }
    plan.mockResolvedValue(resolved)
    const wrapper = await mount()
    await submit(wrapper, 'use my price alert bot')

    expect(wrapper.emitted('attach')).toEqual([[resolved]])
    expect(wrapper.emitted('link')).toBeUndefined()
  })

  it('shows the refusal reason and keeps the sentence to edit', async () => {
    plan.mockResolvedValue({ action: 'unsupported', reason: 'There is no chart widget here.' })
    const wrapper = await mount()
    await submit(wrapper, 'link this to the chart')

    expect(wrapper.text()).toContain('There is no chart widget here.')
    expect(wrapper.emitted('link')).toBeUndefined()
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('link this to the chart')
  })

  // The parser's own refusals used to be hard-coded English; they now carry a code and
  // render in the UI language.
  it('translates a refusal the parser coded instead of showing its English fallback', async () => {
    plan.mockResolvedValue({ action: 'unsupported', reason: 'English fallback', code: 'no_widget' })
    const wrapper = await mount()
    await submit(wrapper, 'link this to the chart')

    expect(wrapper.text()).toContain("Couldn't tell which widget to wire with")
    expect(wrapper.text()).not.toContain('English fallback')
  })

  it('reports a failed call rather than looking like nothing happened', async () => {
    plan.mockResolvedValue(null)
    planError.value = 'ai_unavailable'
    const wrapper = await mount()
    await submit(wrapper, 'link this to the chart')

    expect(wrapper.text()).toContain('Couldn\'t work out what to wire')
  })

  it('stays silent when the call was cancelled rather than failed', async () => {
    plan.mockResolvedValue(null)
    const wrapper = await mount()
    await submit(wrapper, 'link this to the chart')

    expect(wrapper.text()).not.toContain('Couldn\'t work out what to wire')
  })

  it('offers examples until the user starts typing', async () => {
    const wrapper = await mount()
    expect(wrapper.findAll('button.nl-example').length).toBeGreaterThan(0)

    await wrapper.find('textarea').setValue('my own words')

    expect(wrapper.findAll('button.nl-example')).toHaveLength(0)
  })

  it('fills the box from an example instead of submitting it outright', async () => {
    const wrapper = await mount()
    const example = wrapper.findAll('button.nl-example')[0]!
    const text = example.text()
    await example.trigger('click')

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(text)
    expect(plan).not.toHaveBeenCalled()
  })

  it('will not spend a call when the account has nothing to wire up', async () => {
    widgetsRef.value = []
    sourcesRef.value = []
    const wrapper = await mount()
    await submit(wrapper, 'link this to the chart')

    expect(plan).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Nothing to wire up yet')
  })
})
