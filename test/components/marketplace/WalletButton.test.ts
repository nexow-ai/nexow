// The one control that gets a wallet attached, and the four answers it has to give.
//
// This is worth a component test rather than only a composable one because the bug
// it fixes was never in the logic — it was in what got RENDERED. On a phone the
// marketplace showed "Get Phantom", pointing at an extension store; the buyer
// installed the app, came back, and the page still could not talk to it, because no
// phone browser injects a provider. The fix is only real if the mobile branch
// actually renders a link into Phantom's own browser, so that is what is asserted.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WalletButton from '~/components/marketplace/WalletButton.vue'

const ADDRESS = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'

const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'

function setAgent(userAgent: string, maxTouchPoints = 0) {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true })
}

function installProvider() {
  ;(window as unknown as { phantom?: unknown }).phantom = {
    solana: {
      isPhantom: true,
      connect: vi.fn(async () => ({ publicKey: { toBase58: () => ADDRESS } })),
      disconnect: vi.fn(async () => {}),
      signAndSendTransaction: vi.fn(),
      on: vi.fn(),
      off: vi.fn()
    }
  }
}

/** The wallet state is app-wide and its detection wires exactly once, so each case
 *  starts from nothing rather than inheriting the previous one's browser. */
function resetWallet() {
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
  delete (window as unknown as { solana?: unknown }).solana
  setAgent(DESKTOP_UA)
  resetWallet()
})

afterEach(() => {
  delete (window as unknown as { phantom?: unknown }).phantom
})

describe('MarketplaceWalletButton', () => {
  it('offers one-click connect when a provider is right there', async () => {
    installProvider()
    const wrapper = await mountSuspended(WalletButton)

    expect(wrapper.text()).toContain('Connect Phantom')
    // A connect is a click, not a navigation — nothing to follow.
    expect(wrapper.find('a').exists()).toBe(false)
  })

  // The bug this whole change exists for.
  it('hands a phone off to Phantom’s browser instead of an extension store', async () => {
    setAgent(IPHONE_UA)
    history.replaceState({}, '', '/?market=listing-42')
    const wrapper = await mountSuspended(WalletButton)

    expect(wrapper.text()).toContain('Open in Phantom')
    expect(wrapper.text()).not.toContain('Get Phantom')

    const href = wrapper.find('a').attributes('href') ?? ''
    expect(href.startsWith('https://phantom.app/ul/browse/')).toBe(true)
    // …and it carries the listing across, so the buyer lands where they left.
    expect(decodeURIComponent(href)).toContain('/?market=listing-42')
  })

  it('offers the extension on a desktop, where that really is the answer', async () => {
    setAgent(DESKTOP_UA)
    const wrapper = await mountSuspended(WalletButton)

    expect(wrapper.text()).toContain('Get Phantom')
    expect(wrapper.find('a').attributes('href')).toBe('https://phantom.app/download')
  })

  it('offers to swap accounts once one is connected', async () => {
    installProvider()
    useState<string | null>('nexow-wallet-address').value = ADDRESS
    const wrapper = await mountSuspended(WalletButton)

    expect(wrapper.text()).toContain('Change')
    expect(wrapper.text()).not.toContain('Connect Phantom')
  })

  // A surface that already has its own way to change wallets (the share dialog's
  // hand-typed field) would otherwise get two competing controls.
  it('renders nothing when connected and the host owns the change control', async () => {
    installProvider()
    useState<string | null>('nexow-wallet-address').value = ADDRESS
    const wrapper = await mountSuspended(WalletButton, { props: { allowChange: false } })

    expect(wrapper.text().trim()).toBe('')
  })
})
