// The framed wallet row every marketplace surface shares.
//
// Two things are asserted here that the button alone cannot show. First, the row has
// to name the address that will actually be PAID, which is not always the connected
// one — a payout address outlives a session, and a share dialog showing "whichever
// wallet happens to be open" instead of "where your sales land" would be quietly
// lying about money. Second, a phone must still be offered the in-app-browser
// hand-off: the deep link is the better default, but it is not the only route, and
// for anyone whose Nexow sign-in already lives inside Phantom it is the only one.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WalletRow from '~/components/marketplace/WalletRow.vue'

const CONNECTED = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const PAYOUT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'

/**
 * Put the suite on a given device, then re-arm detection.
 *
 * The order is the whole point and it is not a test detail: the composable reads the
 * device ONCE per app, on the first call, because in life a phone does not become a
 * desktop halfway through a session. So a test that changes the user agent after
 * detection has already run is describing a browser that cannot exist, and gets
 * whatever the previous case latched.
 */
function useDevice(userAgent: string, maxTouchPoints = 0) {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true })
  useState('nexow-wallet-wired').value = false
  useState('nexow-wallet-bound').value = false
  useState('nexow-wallet-installed').value = false
  useState('nexow-wallet-mobile').value = false
  useState<string | null>('nexow-wallet-address').value = null
  useState<string | null>('nexow-wallet-error').value = null
  useState('nexow-wallet-connecting').value = false
}

beforeEach(() => {
  delete (window as unknown as { phantom?: unknown }).phantom
  useDevice(DESKTOP_UA)
})

afterEach(() => {
  delete (window as unknown as { phantom?: unknown }).phantom
})

describe('MarketplaceWalletRow', () => {
  it('says plainly when there is no wallet yet', async () => {
    const wrapper = await mountSuspended(WalletRow, { props: { label: 'Paid to' } })

    expect(wrapper.text()).toContain('Paid to')
    expect(wrapper.text()).toContain('No wallet connected')
  })

  // The address a sale is paid to can outlive the session that set it — a previous
  // listing recorded one, or the author typed a different one on purpose.
  it('names the address that will be paid, not whichever wallet is open', async () => {
    useState<string | null>('nexow-wallet-address').value = CONNECTED
    const wrapper = await mountSuspended(WalletRow, {
      props: { label: 'Paid to', address: PAYOUT }
    })

    expect(wrapper.text()).toContain('EPjFWd')
    expect(wrapper.text()).not.toContain('7xKXtg')
  })

  it('falls back to the connected wallet when the host names no address', async () => {
    useState<string | null>('nexow-wallet-address').value = CONNECTED
    const wrapper = await mountSuspended(WalletRow, { props: { label: 'Paying from' } })

    expect(wrapper.text()).toContain('7xKXtg')
    // Checkable on chain rather than merely stated.
    expect(wrapper.find('a[href*="solscan.io/account/"]').exists()).toBe(true)
  })

  it('offers a phone the in-app browser as a second route', async () => {
    useDevice(IPHONE_UA)
    history.replaceState({}, '', '/?market=listing-42')
    const wrapper = await mountSuspended(WalletRow, { props: { label: 'Paying from' } })

    const handOff = wrapper.find('a[href^="https://phantom.app/ul/browse/"]')
    expect(handOff.exists()).toBe(true)
    // …carrying the listing across, so the buyer lands where they left.
    expect(decodeURIComponent(handOff.attributes('href') ?? '')).toContain('/?market=listing-42')
  })

  it('does not offer the hand-off on a desktop, where it would go nowhere useful', async () => {
    useDevice(DESKTOP_UA)
    const wrapper = await mountSuspended(WalletRow, { props: { label: 'Paying from' } })

    expect(wrapper.find('a[href^="https://phantom.app/ul/browse/"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Get Phantom')
  })
})
