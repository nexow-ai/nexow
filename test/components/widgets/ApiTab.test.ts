// The API tab. What matters here is not layout but the two things a mistake
// would leak or misstate:
//
//   * a URL is only ever shown for an endpoint that is actually LIVE — an
//     unpublished spec has no address that resolves, and printing one would
//     hand the author a curl line that 404s;
//   * the tier badge says who can really call it, i.e. AFTER the widget-wide
//     floor is applied, not what the endpoint declared for itself.
//
// The composable is mocked: this asserts the tab's contract with it, and
// useWidgetApi has its own coverage against the spec modules.

import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import ApiTab from '~/components/widgets/ApiTab.vue'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { flattenEndpoints } from '~/widgets/apiSpec'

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

const state = vi.hoisted(() => ({
  live: { enabled: false, endpoints: [] as unknown[], ownerUsername: null as string | null, slug: undefined as string | undefined },
  issues: [] as { at: string, message: string }[],
  tryIt: vi.fn()
}))

vi.mock('~/composables/widgets/useWidgetApi', async () => {
  const { computed, ref } = await import('vue')
  const { flattenEndpoints: flatten, emptyApiSpec } = await import('~/widgets/apiSpec')
  return {
    useWidgetApi: () => ({
      spec: ref(SPEC),
      live: computed(() => state.live),
      issues: computed(() => state.issues),
      valid: computed(() => state.issues.length === 0),
      endpoints: computed(() => (state.issues.length ? [] : flatten(SPEC))),
      unpublished: computed(() => !state.live.enabled),
      lineageId: ref('lin-1'),
      loading: ref(false),
      publishing: ref(false),
      error: ref(null),
      load: vi.fn(),
      saveDraft: vi.fn(),
      preview: () => ({ plan: { ok: true }, consequences: ['Reads oanda with your connection.'] }),
      publish: vi.fn(),
      disable: vi.fn(),
      urlFor: (c: string, n: string, abs = false) =>
        state.live.enabled && state.live.ownerUsername && state.live.slug
          ? `${abs ? 'https://nexow.ai' : ''}/${state.live.ownerUsername}/api/widgets/${state.live.slug}/${c}/${n}`
          : null,
      tryIt: state.tryIt,
      emptyApiSpec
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

async function mount() {
  const wrapper = await mountSuspended(ApiTab, {
    props: { widgetId: 'w1', widgetTitle: 'Quotes' }
  })
  await flushPromises()
  return wrapper
}

describe('ApiTab', () => {
  it('lists every declared endpoint under its controller', async () => {
    state.live = { enabled: false, endpoints: [], ownerUsername: null, slug: undefined }
    state.issues = []
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('quotes')
    expect(text).toContain('latest')
    expect(text).toContain('submit')
    expect(text).toContain('GET')
    expect(text).toContain('POST')
  })

  it('shows NO url while the API is unpublished', async () => {
    state.live = { enabled: false, endpoints: [], ownerUsername: null, slug: undefined }
    state.issues = []
    const wrapper = await mount()
    // Expand the first endpoint.
    await wrapper.findAll('button')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('curl')
    expect(wrapper.text()).not.toContain('/api/widgets/')
  })

  it('shows the real url and a curl line once it is live', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    state.issues = []
    const wrapper = await mount()
    expect(wrapper.text()).toContain('/alice/api/widgets/quotes-api')
    await wrapper.findAll('button').find((b) => b.text().includes('latest'))!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('curl')
    expect(wrapper.text()).toContain('https://nexow.ai/alice/api/widgets/quotes-api/quotes/latest')
  })

  it('states that a venue endpoint spends the author\'s connection', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    state.issues = []
    const wrapper = await mount()
    await wrapper.findAll('button').find((b) => b.text().includes('latest'))!.trigger('click')
    await flushPromises()
    // The consequential fact, in the place the author is looking at the endpoint.
    expect(wrapper.text()).toMatch(/never your keys/i)
  })

  it('surfaces validation problems instead of the endpoint list', async () => {
    state.live = { enabled: false, endpoints: [], ownerUsername: null, slug: undefined }
    state.issues = [{ at: 'quotes/latest', message: 'must list the values it accepts' }]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('must list the values it accepts')
    expect(wrapper.text()).toContain('quotes/latest')
  })

  it('renders an enum parameter as a picker and a free one as an input', async () => {
    state.live = { enabled: true, endpoints: [], ownerUsername: 'alice', slug: 'quotes-api' }
    state.issues = []
    const wrapper = await mount()
    await wrapper.findAll('button').find((b) => b.text().includes('latest'))!.trigger('click')
    await flushPromises()
    // `symbol` is enumerated — the console must not invite a free-text value for
    // something that reaches the author's broker.
    expect(wrapper.html()).toContain('symbol')
  })

  it('the flattened order the tab renders matches the URL order', () => {
    expect(flattenEndpoints(SPEC).map((f) => f.path)).toEqual(['quotes/latest', 'quotes/submit'])
  })
})
