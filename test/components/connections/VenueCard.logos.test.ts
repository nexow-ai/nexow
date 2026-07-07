import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VenueCard from '~/components/connections/VenueCard.vue'
import { getVenue } from '~/connections/connectionCatalog'

describe('VenueCard logos', () => {
  it('renders bundled logo src without IPX rewriting', async () => {
    const alpaca = getVenue('alpaca')!
    expect(alpaca.logoUrl).toBeTruthy()

    const wrapper = await mountSuspended(VenueCard, {
      props: { venue: alpaca, connectionCount: 0 }
    })

    const src = wrapper.find('img').attributes('src')
    expect(src).toBe(alpaca.logoUrl)
    expect(src).not.toContain('/_ipx/')
  })
})
