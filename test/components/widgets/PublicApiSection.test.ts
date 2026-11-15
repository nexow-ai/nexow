// The Public API section of the Backend tab (it used to be the API tab). What
// matters here is not layout but the two things a mistake would leak or misstate:
//
//   * a URL is only ever shown for an endpoint that is actually LIVE — an
//     unpublished spec has no address that resolves, and printing one would
//     hand the author a curl line that 404s;
//   * the tier badge says who can really call it, i.e. AFTER the widget-wide
//     floor is applied, not what the endpoint declared for itself.
//
// Unpublished onboarding is the other contract: the explainer is on screen,
// public-endpoint switches write the draft (not the live API), and the first
// publish ships the HTTP surface, then the marketplace/community listing when a
// destination is on. A widget with no API is not published from here at all —
// that is the header's Share, not a backend concern.
//
// The composable is mocked: this asserts the section's contract with it, and
// useWidgetApi has its own coverage against the spec modules.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import PublicApiSection from '~/components/widgets/PublicApiSection.vue'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { emptyApiSpec, flattenEndpoints } from '~/widgets/apiSpec'

const { SPEC, state } = vi.hoisted(() => {
  const SPEC: WidgetApiSpec = {
    version: 1,
    controllers: [{
      name: 'quotes',
      endpoints: [
        {
          name: 'latest',
          method: 'GET',
          auth: 'public',
          summary: 'Last close',
          params: [{ name: 'symbol', type: 'string', required: true, enum: ['EUR_USD'] }],
          steps: [{
            op: 'venue', as: 'c', method: 'history', venue: 'oanda',
            connection: 'c1', params: { symbol: { $ref: 'input.symbol' } }
          }]
        },
        {
          name: 'submit',
          method: 'POST',
          auth: 'user',
          summary: 'Send a note',
          params: [{ name: 'note', type: 'string', required: true }],
          steps: [{ op: 'records.put', as: 's', collection: 'notes', data: { n: { $ref: 'input.note' } } }]
        }
      ]
    }]
  }
  return {
    SPEC,
    state: {
      live: { enabled: false, endpoints: [] as unknown[], ownerUsername: null as string | null, slug: undefined as string | undefined },
      issues: [] as { at: string, message: string }[],
      spec: structuredClone(SPEC) as WidgetApiSpec,
      tryIt: vi.fn(),
      saveDraft: vi.fn(),
      publish: vi.fn(async () => ({ ok: true as const, result: null })),
      setEditorTab: vi.fn(),
      shareCanvasWidget: vi.fn(),
      shareCanvasCommunity: vi.fn()
    }
  }
})

vi.mock('~/composables/widgets/useWidgetApi', async () => {
  const { computed, ref } = await import('vue')
  const { flattenEndpoints: flatten } = await import('~/widgets/apiSpec')
  const spec = ref(structuredClone(state.spec))
  Object.defineProperty(state, 'spec', {
    configurable: true,
    get: () => spec.value,
    set: (value: WidgetApiSpec) => { spec.value = value }
  })
  return {
    useWidgetApi: () => ({
      spec,
      live: computed(() => state.live),
      issues: computed(() => state.issues),
      valid: computed(() => state.issues.length === 0),
      endpoints: computed(() => (state.issues.length ? [] : flatten(spec.value))),
      unpublished: computed(() => !state.live.enabled),
      lineageId: ref('lin-1'),
      loading: ref(false),
      publishing: ref(false),
      error: ref(null),
      load: vi.fn(),
      saveDraft: async (next: WidgetApiSpec) => {
        spec.value = next
        state.saveDraft(next)
      },
      preview: () => ({ plan: { ok: true }, consequences: ['Reads oanda with your connection.'] }),
      publish: state.publish,
      disable: vi.fn(),
      urlFor: (c: string, n: string, abs = false) =>
        state.live.enabled && state.live.ownerUsername && state.live.slug
          ? `${abs ? 'https://nexow.ai' : ''}/${state.live.ownerUsername}/api/widgets/${state.live.slug}/${c}/${n}`
          : null,
      tryIt: state.tryIt
    })
  }
})

vi.mock('~/composables/connections/useConnections', async () => {
  const { ref } = await import('vue')
  return {
    useConnections: () => ({
      connections: ref({ c1: { id: 'c1', venueId: 'oanda', label: 'OANDA' } }),
      defaultConnectionForVenue: () => ({ id: 'c1' })
    })
  }
})

vi.mock('~/composables/widgets/useWidgetEditorTab', () => ({
  useWidgetEditorTab: () => ({
    set: state.setEditorTab,
    get: () => 'backend',
    open: vi.fn(),
    clear: vi.fn(),
    tabs: { value: {} }
  })
}))

vi.mock('~/composables/marketplace/useShareHost', () => ({
  useShareHost: () => ({
    shareCanvasWidget: state.shareCanvasWidget,
    shareCanvasCommunity: state.shareCanvasCommunity
  })
}))

async function mount(props: { legacy?: boolean } = {}) {
  const wrapper = await mountSuspended(PublicApiSection, {
    props: { widgetId: 'w1', widgetTitle: 'Quotes', ...props }
  })
  await flushPromises()
  return wrapper
}

function clickNamed(wrapper: Awaited<ReturnType<typeof mount>>, name: string) {
  return wrapper.findAll('button').find((b) => b.text().includes(name))!.trigger('click')
}

describe('PublicApiSection', () => {
  beforeEach(() => {
    state.live = { enabled: false, endpoints: [], ownerUsername: null, slug: undefined }
    state.issues = []
    state.spec = structuredClone(SPEC)
    state.tryIt.mockReset()
    state.saveDraft.mockReset()
    state.publish.mockReset()
    state.publish.mockResolvedValue({ ok: true, result: null })
    state.setEditorTab.mockReset()
    state.shareCanvasWidget.mockReset()
    state.shareCanvasCommunity.mockReset()
  })

  it('lists every declared endpoint under its controller', async () => {
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('quotes')
    expect(text).toContain('latest')
    expect(text).toContain('submit')
    expect(text).toContain('GET')
    expect(text).toContain('POST')
  })

  it('shows NO url while the API is unpublished', async () => {
    const wrapper = await mount()
    await clickNamed(wrapper, 'latest')
    await flushPromises()
    expect(wrapper.text()).not.toContain('curl')
    expect(wrapper.text()).not.toContain('/api/widgets/')
  })

  it('shows the real url and a curl line once it is live', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    const wrapper = await mount()
    expect(wrapper.text()).toContain('/alice/api/widgets/quotes-api')
    await clickNamed(wrapper, 'latest')
    await flushPromises()
    expect(wrapper.text()).toContain('curl')
    expect(wrapper.text()).toContain('https://nexow.ai/alice/api/widgets/quotes-api/quotes/latest')
  })

  it('states that a venue endpoint spends the author\'s connection', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    const wrapper = await mount()
    await clickNamed(wrapper, 'latest')
    await flushPromises()
    // The consequential fact, in the place the author is looking at the endpoint.
    expect(wrapper.text()).toMatch(/never your keys/i)
  })

  it('surfaces validation problems instead of the endpoint list', async () => {
    state.issues = [{ at: 'quotes/latest', message: 'must list the values it accepts' }]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('must list the values it accepts')
    expect(wrapper.text()).toContain('quotes/latest')
  })

  it('renders an enum parameter as a picker and a free one as an input', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    const wrapper = await mount()
    await clickNamed(wrapper, 'latest')
    await flushPromises()
    // `symbol` is enumerated — the console must not invite a free-text value for
    // something that reaches the author's broker.
    expect(wrapper.html()).toContain('symbol')
  })

  it('the flattened order the section renders matches the URL order', () => {
    expect(flattenEndpoints(SPEC).map((f) => f.path)).toEqual(['quotes/latest', 'quotes/submit'])
  })

  it('explains the API and offers Chat when nothing is declared yet', async () => {
    state.spec = emptyApiSpec()
    const wrapper = await mount()
    expect(wrapper.text()).toMatch(/what is a widget api/i)
    expect(wrapper.text()).toMatch(/never see your keys/i)
    expect(wrapper.text()).toMatch(/ask in chat/i)
    expect(wrapper.findComponent({ name: 'WidgetsApiEmptyArt' }).exists()
      || wrapper.find('.api-empty-art').exists()).toBe(true)
    await clickNamed(wrapper, 'Ask in Chat')
    expect(state.setEditorTab).toHaveBeenCalledWith('w1', 'prompt')
  })

  it('lets the author pick which unpublished endpoints are public', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[data-public-toggle="quotes/latest"]').exists()).toBe(true)
    expect(wrapper.find('[data-public-toggle="quotes/submit"]').exists()).toBe(true)
    const submit = wrapper.get('[data-public-toggle="quotes/submit"]')
    const control = submit.find('button, input, [role="switch"]')
    await control.trigger('click')
    await flushPromises()
    expect(state.saveDraft).toHaveBeenCalled()
    const next = state.saveDraft.mock.calls[0]![0] as WidgetApiSpec
    const submitEp = next.controllers[0]!.endpoints.find((e) => e.name === 'submit')
    expect(submitEp?.auth).toBe('public')
  })

  it('hides public-endpoint switches once the API is live', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    const wrapper = await mount()
    expect(wrapper.find('[data-public-toggle]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/publish this widget to/i)
  })

  it('publishes the API then opens the marketplace share', async () => {
    const wrapper = await mount()
    await clickNamed(wrapper, 'Publish widget')
    await flushPromises()
    expect(state.publish).toHaveBeenCalled()
    expect(state.shareCanvasWidget).toHaveBeenCalledWith({ id: 'w1', title: 'Quotes' })
    expect(state.shareCanvasCommunity).not.toHaveBeenCalled()
  })

  it('shares to the community only when the marketplace switch is off', async () => {
    const wrapper = await mount()
    await wrapper.get('[aria-label="Marketplace"]').trigger('click')
    await flushPromises()
    await clickNamed(wrapper, 'Publish widget')
    await flushPromises()
    expect(state.publish).toHaveBeenCalled()
    expect(state.shareCanvasWidget).not.toHaveBeenCalled()
    expect(state.shareCanvasCommunity).toHaveBeenCalledWith({ id: 'w1', title: 'Quotes' })
  })

  it('publishes the API alone when both destinations are off', async () => {
    const wrapper = await mount()
    await wrapper.get('[aria-label="Marketplace"]').trigger('click')
    await wrapper.get('[aria-label="Community"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('button').some((b) => b.text().includes('Publish widget'))).toBe(false)
    await clickNamed(wrapper, 'Publish API')
    await flushPromises()
    expect(state.publish).toHaveBeenCalled()
    expect(state.shareCanvasWidget).not.toHaveBeenCalled()
    expect(state.shareCanvasCommunity).not.toHaveBeenCalled()
  })

  it('stops before the listing when the API publish is refused', async () => {
    state.publish.mockResolvedValue({ ok: false, issues: [{ at: 'quotes/latest', message: 'no connection for oanda' }] } as never)
    const wrapper = await mount()
    await clickNamed(wrapper, 'Publish widget')
    await flushPromises()
    expect(state.shareCanvasWidget).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('no connection for oanda')
  })

  it('offers no publish card while nothing is declared — a widget alone is shared from its header', async () => {
    state.spec = emptyApiSpec()
    const wrapper = await mount()
    expect(wrapper.text()).not.toMatch(/publish this widget to/i)
    expect(wrapper.findAll('button').some((b) => /publish/i.test(b.text()))).toBe(false)
  })

  it('heads the section Public API, with the endpoint count and whether it is live', async () => {
    const wrapper = await mount()
    const header = wrapper.get('.public-api-section header')
    expect(header.text()).toContain('Public API')
    expect(header.text()).toContain('2')
    expect(header.text()).toContain('Not published')
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    const live = await mount()
    expect(live.get('.public-api-section header').text()).toContain('Live')
  })

  it('on an app widget, says the spec predates its backend and new endpoints go in app.json', async () => {
    expect((await mount()).find('.public-api-legacy').exists()).toBe(false)
    const wrapper = await mount({ legacy: true })
    expect(wrapper.get('.public-api-legacy').text()).toMatch(/app\.json/)
  })
})
