import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VenueCard from '~/components/connections/VenueCard.vue'
import { getVenue } from '~/connections/connectionCatalog'

describe('VenueCard logos', () => {
  it('renders bundled logo src without IPX rewriting', async () => {
    const alpaca = getVenue('alpaca')!
    expect(alpaca.logoUrl).toBeTruthy()

    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: alpaca, connectionCount: 0, connected: false }
    })

    const src = wrapper.find('img').attributes('src')
    expect(src).toBe(alpaca.logoUrl)
    expect(src).not.toContain('/_ipx/')
  })

  it('applies connected border class from connected prop, not connectionCount alone', async () => {
    const binance = getVenue('binance')!
    // Keyless/public venues are connected with zero stored accounts.
    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: binance, connectionCount: 0, connected: true }
    })

    expect(wrapper.find('button').classes()).toContain('venue-card--connected')
  })

  it('shows green globe for public/keyless venues with zero accounts', async () => {
    const binance = getVenue('binance')!
    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: binance, connectionCount: 0, connected: true }
    })

    // UIcon is stubbed to a span that keeps the `name` attr.
    expect(wrapper.find('[name="i-lucide-globe"]').exists()).toBe(true)
    expect(wrapper.find('[name="i-lucide-plug"]').exists()).toBe(false)
  })

  it('shows both public globe and keyed plug when a public venue has saved accounts', async () => {
    const binance = getVenue('binance')!
    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: binance, connectionCount: 1, connected: true }
    })

    expect(wrapper.find('[name="i-lucide-globe"]').exists()).toBe(true)
    expect(wrapper.find('[name="i-lucide-plug"]').exists()).toBe(true)
  })

  it('shows keyed plug only for requiresKey venues with saved accounts', async () => {
    const oanda = getVenue('oanda')!
    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: oanda, connectionCount: 2, connected: true }
    })

    expect(wrapper.find('[name="i-lucide-plug"]').exists()).toBe(true)
    expect(wrapper.find('[name="i-lucide-globe"]').exists()).toBe(false)
  })

  it('omits connected border class and status icons when not connected', async () => {
    const oanda = getVenue('oanda')!
    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: oanda, connectionCount: 0, connected: false }
    })

    expect(wrapper.find('button').classes()).not.toContain('venue-card--connected')
    expect(wrapper.find('[name="i-lucide-plug"]').exists()).toBe(false)
    expect(wrapper.find('[name="i-lucide-globe"]').exists()).toBe(false)
  })
})
