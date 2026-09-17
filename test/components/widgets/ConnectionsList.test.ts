// The hover detail behind a widget's connection logos. One row per venue, and the
// last row is the one that matters most:
//
// A direct fetch or WebSocket in widget code USED to be presented as a working
// data source — "Custom source · this widget fetches its own data". That was the
// opposite of the truth: the sandbox sets connect-src 'none', so those calls
// always fail. The row reassured the user at exactly the moment their widget was
// broken, and the same chip showed to everyone browsing the published widget.
// It is an ERROR now, it strikes through the hosts that will never resolve, and
// it names the fix.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectionsList from '~/components/widgets/ConnectionsList.vue'
import type { VenueRow, WidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'

const { openVenueConnector } = vi.hoisted(() => ({ openVenueConnector: vi.fn() }))
vi.mock('~/composables/connections/useVenueConnectorLink', () => ({
  useVenueConnectorLink: () => ({ openVenueConnector })
}))

function venue(over: Partial<VenueRow> = {}): VenueRow {
  return {
    venueId: 'binance',
    name: 'Binance',
    keyless: false,
    connections: [],
    venue: { logoUrl: 'https://cdn/binance.png', logoFit: 'contain' },
    ...over
  } as VenueRow
}

const custom = (hosts: string[]): WidgetConnectionRows['custom'] =>
  ({ hosts }) as WidgetConnectionRows['custom']

beforeEach(() => {
  vi.clearAllMocks()
})

const mount = (
  props: {
    venues?: VenueRow[]
    openApis?: { host: string, url: string }[]
    custom?: WidgetConnectionRows['custom']
    addedUrls?: string[]
  } = {}
) =>
  mountSuspended(ConnectionsList, {
    props: { venues: [], openApis: [], custom: null, addedUrls: [], ...props }
  })

const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAll('li')

describe('ConnectionsList', () => {
  describe('a venue row', () => {
    it('shows the venue logo and name', async () => {
      const wrapper = await mount({ venues: [venue()] })

      expect(wrapper.text()).toContain('Binance')
      expect(wrapper.find('img').attributes('src')).toBe('https://cdn/binance.png')
    })

    // A logo designed to bleed to the edges and one designed to sit inside
    // padding need opposite treatment, or one of them looks broken.
    it.each([
      ['contain', 'object-contain'],
      ['cover', 'object-cover']
    ] as const)('fits a %s logo accordingly', async (logoFit, expected) => {
      const wrapper = await mount({
        venues: [venue({ venue: { logoUrl: 'https://cdn/x.png', logoFit } as VenueRow['venue'] })]
      })

      expect(wrapper.find('img').classes()).toContain(expected)
    })

    // A venue with no logo still needs an identifiable tile.
    it('falls back to the venue initial when there is no logo', async () => {
      const wrapper = await mount({ venues: [venue({ venue: undefined, name: 'Kraken' })] })

      expect(wrapper.find('img').exists()).toBe(false)
      expect(wrapper.text()).toContain('K')
    })
  })

  describe('what the row says about access', () => {
    // A keyless venue needs no account, so "not connected" would send the user
    // hunting for a setup step that does not exist.
    it('marks a keyless venue as public data, with nothing to connect', async () => {
      const wrapper = await mount({ venues: [venue({ keyless: true })] })

      expect(wrapper.text()).toContain('Public data (no account)')
      expect(wrapper.findComponent({ name: 'UButton' }).exists()).toBe(false)
    })

    // A keyed venue with no account is the widget's actual blocker; the row is
    // where the fix lives.
    it('warns and offers to connect a keyed venue with no account', async () => {
      const wrapper = await mount({ venues: [venue()] })

      expect(wrapper.text()).toContain('Not connected')
      await wrapper.findComponent({ name: 'UButton' }).trigger('click')
      expect(openVenueConnector).toHaveBeenCalledWith('binance')
    })

    it('lists each connected account by label', async () => {
      const wrapper = await mount({
        venues: [venue({
          connections: [
            { id: 'c1', label: 'Main', status: 'active' },
            { id: 'c2', label: 'Test', status: 'error' }
          ] as VenueRow['connections']
        })]
      })

      expect(wrapper.text()).toContain('Main')
      expect(wrapper.text()).toContain('Test')
      expect(wrapper.text()).not.toContain('Not connected')
    })

    // The dot is the only signal that a connected account has stopped working.
    it.each([
      ['active', 'bg-success'],
      ['error', 'bg-error'],
      ['paused', 'bg-muted']
    ])('marks a %s connection', async (status, expected) => {
      const wrapper = await mount({
        venues: [venue({ connections: [{ id: 'c1', label: 'Main', status }] as VenueRow['connections'] })]
      })

      expect(wrapper.find(`.${expected}`).exists()).toBe(true)
    })

    // Live and paper accounts look identical without it — a dangerous ambiguity
    // on a trading venue.
    it('tags the environment when a connection has one', async () => {
      const wrapper = await mount({
        venues: [venue({
          connections: [{ id: 'c1', label: 'Main', status: 'active', env: 'testnet' }] as VenueRow['connections']
        })]
      })

      expect(wrapper.text()).toContain('testnet')
    })
  })

  describe('a blocked direct fetch', () => {
    // The sandbox sets connect-src 'none': these calls always fail. Presenting
    // them as a working source is the bug this row was rewritten to fix.
    it('is an error, not a feature', async () => {
      const wrapper = await mount({ custom: custom(['api.example.com']) })
      const row = rows(wrapper).at(-1)!

      expect(row.text()).toContain('Blocked network call')
      expect(row.classes()).toContain('bg-error/10')
      expect(wrapper.text()).not.toContain('this widget fetches its own data')
    })

    // Striking them through says "this will never resolve" rather than "this is
    // where the data comes from".
    it('strikes through every host that will never resolve', async () => {
      const wrapper = await mount({ custom: custom(['api.example.com', 'ws.example.com']) })

      expect(wrapper.text()).toContain('api.example.com')
      expect(wrapper.text()).toContain('ws.example.com')
      expect(wrapper.findAll('.line-through')).toHaveLength(2)
    })

    // An error with no fix is just an alarm.
    it('names the way out', async () => {
      const wrapper = await mount({ custom: custom([]) })

      expect(wrapper.text()).toContain('ctx.data.http()')
      expect(wrapper.text()).toContain('or connect the venue')
    })

    // Egress can be blocked without a parseable host list.
    it('still reports the block when no host could be extracted', async () => {
      const wrapper = await mount({ custom: custom([]) })

      expect(wrapper.text()).toContain('Blocked network call')
      expect(wrapper.find('.line-through').exists()).toBe(false)
    })

    it('stays out of the way when the widget makes no direct calls', async () => {
      const wrapper = await mount({ venues: [venue()] })

      expect(wrapper.text()).not.toContain('Blocked network call')
      expect(rows(wrapper)).toHaveLength(1)
    })
  })

  // A keyless public endpoint is a real data source, and it is the ONLY thing behind
  // widgets built on open data — which had nothing to show here at all before, since
  // ctx.data.http() has no venue, no key and no connection row.
  describe('a public API row', () => {
    const api = [{ host: 'api.frankfurter.app', url: 'https://api.frankfurter.app/latest' }]

    it('names the host and says no account is needed', async () => {
      const wrapper = await mount({ openApis: api })

      expect(wrapper.text()).toContain('api.frankfurter.app')
      expect(wrapper.text()).toContain('Public API')
    })

    // The blocked row is an error and says so; this one works. Presenting them alike
    // would repeat the mistake the blocked row exists to correct.
    it('is not presented as a blocked call', async () => {
      const wrapper = await mount({ openApis: api })

      expect(wrapper.text()).not.toContain('Blocked network call')
      expect(wrapper.find('.bg-error\\/10').exists()).toBe(false)
    })
  })

  // The popover is opened for one venue or for the merged "+N" remainder.
  it('renders every venue it was handed', async () => {
    const wrapper = await mount({
      venues: [venue(), venue({ venueId: 'kraken', name: 'Kraken' })],
      custom: custom(['api.example.com'])
    })

    expect(rows(wrapper)).toHaveLength(3)
  })

  it('renders venues, public APIs and the blocked row together', async () => {
    const wrapper = await mount({
      venues: [venue()],
      openApis: [{ host: 'api.frankfurter.app', url: 'https://api.frankfurter.app/latest' }],
      custom: custom(['api.example.com'])
    })

    expect(rows(wrapper)).toHaveLength(3)
  })

  // ADDED ENDPOINTS. The blocked row names the fix; this is the fix being one click
  // away, because the host it would refuse is already on screen.
  describe('an added endpoint', () => {
    it('offers to adopt a blocked host as an endpoint', async () => {
      const wrapper = await mount({ custom: custom(['api.example.com']) })

      const button = wrapper.findAll('button').at(-1)!
      await button.trigger('click')

      expect(wrapper.emitted('addUrl')).toEqual([['api.example.com']])
    })

    it('shows a pinned endpoint as a real source, with its full URL', async () => {
      const wrapper = await mount({ addedUrls: ['url:https://api.example.com/v1/items'] })

      expect(rows(wrapper)).toHaveLength(1)
      expect(wrapper.text()).toContain('api.example.com')
      // The path matters: two pins can share a host and mean different endpoints.
      expect(wrapper.text()).toContain('https://api.example.com/v1/items')
    })
  })

  it('renders nothing for a widget with no connections at all', async () => {
    const wrapper = await mount()

    expect(rows(wrapper)).toHaveLength(0)
  })
})
