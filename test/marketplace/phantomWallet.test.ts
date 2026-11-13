// Reaching the wallet — the half of the payment rail that runs before any money
// moves, and the half that used to be wrong on every phone.
//
// Three claims are worth holding down here, because each one silently disables the
// marketplace for somebody when it breaks:
//
//   * WHETHER A WALLET EXISTS is a question with a changing answer. It was asked
//     once, at first render, and cached forever — so a provider that finished
//     injecting a moment later was invisible for the rest of the session, and the UI
//     offered an install link to someone who already had it.
//
//   * THE MOBILE HAND-OFF URL is the only way a phone ever reaches Phantom, and it
//     is a link the app builds by hand. A mis-encoded one doesn't error, it just
//     lands the buyer somewhere that isn't the listing they were reading.
//
//   * THE WALLET'S OWN EVENTS decide which account the app names. Switching account
//     in Phantom has to move the address, because that address is where a seller's
//     money goes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import {
  PayError,
  connectPhantom,
  hasPhantom,
  isMobileBrowser,
  phantomBrowseUrl,
  waitForPhantom,
  watchPhantomAccount
} from '~/marketplace/solana'

const ADDRESS = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const OTHER = '4Nd1mQe2s8kLp9ZbXcVuT7yRw3JhGfDs5AqPzXnMbCkR'

const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1'
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36'
/** iPadOS 13+ ships a desktop UA; only the touch points give it away. */
const IPAD_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15'

function setAgent(userAgent: string, maxTouchPoints = 0) {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(window.navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true })
}

interface FakeProvider {
  isPhantom: boolean
  handlers: Record<string, ((...args: unknown[]) => void)[]>
  on: (event: string, handler: (...args: unknown[]) => void) => void
  off: (event: string, handler: (...args: unknown[]) => void) => void
  emit: (event: string, ...args: unknown[]) => void
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  signAndSendTransaction: ReturnType<typeof vi.fn>
}

function installProvider(): FakeProvider {
  const handlers: FakeProvider['handlers'] = {}
  const provider: FakeProvider = {
    isPhantom: true,
    handlers,
    on(event, handler) {
      ;(handlers[event] ??= []).push(handler)
    },
    off(event, handler) {
      handlers[event] = (handlers[event] ?? []).filter((h) => h !== handler)
    },
    emit(event, ...args) {
      for (const handler of handlers[event] ?? []) handler(...args)
    },
    connect: vi.fn(async () => ({ publicKey: { toBase58: () => ADDRESS } })),
    disconnect: vi.fn(async () => {}),
    signAndSendTransaction: vi.fn(async () => ({ signature: 'sig' }))
  }
  ;(window as unknown as { phantom?: unknown }).phantom = { solana: provider }
  return provider
}

function removeProvider() {
  delete (window as unknown as { phantom?: unknown }).phantom
  delete (window as unknown as { solana?: unknown }).solana
}

beforeEach(() => {
  removeProvider()
  setAgent(DESKTOP_UA)
})

afterEach(() => {
  vi.useRealTimers()
  removeProvider()
})

describe('is there a wallet in this browser', () => {
  it('says no when nothing is injected', () => {
    expect(hasPhantom()).toBe(false)
  })

  it('says yes only for a provider that claims to be Phantom', () => {
    ;(window as unknown as { solana?: unknown }).solana = { isPhantom: false }
    expect(hasPhantom()).toBe(false)
    installProvider()
    expect(hasPhantom()).toBe(true)
  })

  // window.phantom.solana is preferred over the legacy window.solana alias, which
  // other wallets also claim.
  it('prefers the namespaced provider over the legacy alias', () => {
    ;(window as unknown as { solana?: unknown }).solana = { isPhantom: true, legacy: true }
    installProvider()
    expect((hasPhantom() && (window as unknown as { phantom: { solana: unknown } }).phantom.solana)).toBeTruthy()
  })
})

describe('waiting for a provider that has not injected yet', () => {
  it('returns immediately when one is already there', async () => {
    const provider = installProvider()
    await expect(waitForPhantom(50)).resolves.toBe(provider)
  })

  // The case the old one-shot check got wrong: a wallet that shows up a moment after
  // the page paints was treated as absent for the rest of the session.
  it('resolves with a provider that arrives late', async () => {
    vi.useFakeTimers()
    const pending = waitForPhantom(3000)
    const provider = installProvider()
    await vi.advanceTimersByTimeAsync(300)
    await expect(pending).resolves.toBe(provider)
  })

  it('gives up with null rather than hanging', async () => {
    vi.useFakeTimers()
    const pending = waitForPhantom(1000)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(pending).resolves.toBeNull()
  })
})

describe('which devices can never inject a provider', () => {
  it('knows a desktop from a phone', () => {
    setAgent(DESKTOP_UA)
    expect(isMobileBrowser()).toBe(false)
    setAgent(IPHONE_UA)
    expect(isMobileBrowser()).toBe(true)
    setAgent(ANDROID_UA)
    expect(isMobileBrowser()).toBe(true)
  })

  // An iPad reporting itself as a Mac is exactly the device that most needs the
  // hand-off, so getting this wrong sends a tablet to a Chrome extension page.
  it('catches an iPad hiding behind a desktop user agent', () => {
    setAgent(IPAD_UA, 5)
    expect(isMobileBrowser()).toBe(true)
    setAgent(IPAD_UA, 0)
    expect(isMobileBrowser()).toBe(false)
  })
})

describe('the link that reopens this page inside Phantom', () => {
  it('encodes the target so a query string survives the trip', () => {
    const url = phantomBrowseUrl('https://nexow.ai/?market=abc123&w=Forex', 'https://nexow.ai')
    expect(url.startsWith('https://phantom.app/ul/browse/')).toBe(true)
    expect(url).toContain(encodeURIComponent('https://nexow.ai/?market=abc123&w=Forex'))
    expect(url).toContain(`ref=${encodeURIComponent('https://nexow.ai')}`)
  })

  // The whole point of carrying the URL is landing back on the same listing. An
  // unencoded `&` would truncate it into a link to the home screen.
  it('round-trips to exactly the page it was built from', () => {
    const target = 'https://nexow.ai/?market=abc123&screen=Oanda'
    const url = new URL(phantomBrowseUrl(target, 'https://nexow.ai'))
    const carried = decodeURIComponent(url.pathname.replace('/ul/browse/', ''))
    expect(carried).toBe(target)
    expect(url.searchParams.get('ref')).toBe('https://nexow.ai')
  })

  it('defaults to wherever the reader currently is', () => {
    history.replaceState({}, '', '/?market=deep-link-me')
    expect(decodeURIComponent(phantomBrowseUrl())).toContain('/?market=deep-link-me')
  })
})

describe('following the wallet when it changes on its own', () => {
  it('reports the account someone switched to', () => {
    const provider = installProvider()
    const seen: (string | null)[] = []
    watchPhantomAccount((address) => seen.push(address))

    provider.emit('accountChanged', { toBase58: () => OTHER })
    expect(seen).toEqual([OTHER])
  })

  // Phantom hands back nothing when the new account has not trusted this site. That
  // is a disconnect as far as this app is concerned — continuing to name the old
  // address would be naming a wallet the user has left.
  it('treats an untrusted switch as a disconnect', () => {
    const provider = installProvider()
    const seen: (string | null)[] = []
    watchPhantomAccount((address) => seen.push(address))

    provider.emit('accountChanged', undefined)
    provider.emit('disconnect')
    expect(seen).toEqual([null, null])
  })

  it('stops listening when told to', () => {
    const provider = installProvider()
    const seen: (string | null)[] = []
    const stop = watchPhantomAccount((address) => seen.push(address))

    stop()
    provider.emit('accountChanged', { toBase58: () => OTHER })
    expect(seen).toEqual([])
  })

  it('is a no-op rather than a crash when there is no provider', () => {
    expect(() => watchPhantomAccount(() => {})()).not.toThrow()
  })
})

// ---------------------------------------------------------------------------------
// The composable — the state every marketplace surface reads
// ---------------------------------------------------------------------------------

type WalletApi = ReturnType<typeof useSolanaWallet>

/** Mount a bare harness so the composable wires into a live component scope, with
 *  the shared state reset first — it is app-wide, and detection wires exactly once. */
async function mountWallet(): Promise<WalletApi> {
  let api!: WalletApi
  const Harness = defineComponent({
    setup() {
      useState('nexow-wallet-wired').value = false
      useState('nexow-wallet-bound').value = false
      useState('nexow-wallet-installed').value = false
      useState('nexow-wallet-mobile').value = false
      useState<string | null>('nexow-wallet-address').value = null
      useState<string | null>('nexow-wallet-error').value = null
      useState('nexow-wallet-connecting').value = false
      api = useSolanaWallet()
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  return api
}

describe('what the marketplace offers, per situation', () => {
  it('offers the hand-off on a phone with no provider — never an install link', async () => {
    setAgent(IPHONE_UA)
    history.replaceState({}, '', '/?market=listing-42')
    const wallet = await mountWallet()

    expect(wallet.installed.value).toBe(false)
    expect(wallet.canHandOff.value).toBe(true)
    expect(wallet.needsInstall.value).toBe(false)
    expect(wallet.handOffUrl.value.startsWith('https://phantom.app/ul/browse/')).toBe(true)
    // …pointed at the listing being read, not at wherever the app booted.
    expect(decodeURIComponent(wallet.handOffUrl.value)).toContain('/?market=listing-42')
  })

  it('offers the extension on a desktop with no provider', async () => {
    setAgent(DESKTOP_UA)
    const wallet = await mountWallet()

    expect(wallet.canHandOff.value).toBe(false)
    expect(wallet.needsInstall.value).toBe(true)
  })

  // Inside Phantom's own in-app browser the provider IS injected, so a phone offers
  // neither — it connects, exactly like a desktop. That is what makes the hand-off
  // worth doing at all.
  it('offers neither once a provider exists, phone or not', async () => {
    setAgent(ANDROID_UA)
    installProvider()
    const wallet = await mountWallet()

    expect(wallet.installed.value).toBe(true)
    expect(wallet.canHandOff.value).toBe(false)
    expect(wallet.needsInstall.value).toBe(false)
  })

  it('notices a provider that only shows up after the first render', async () => {
    setAgent(ANDROID_UA)
    const wallet = await mountWallet()
    expect(wallet.installed.value).toBe(false)

    installProvider()
    await wallet.restore()

    expect(wallet.installed.value).toBe(true)
    expect(wallet.canHandOff.value).toBe(false)
  })
})

describe('the connected address', () => {
  it('comes back silently for a site the wallet already trusts', async () => {
    installProvider()
    const wallet = await mountWallet()

    await wallet.restore()
    expect(wallet.address.value).toBe(ADDRESS)
    expect(wallet.connected.value).toBe(true)
  })

  // A payout address is money. If the wallet moves and the app doesn't, a seller
  // ends up publishing a listing that pays an account they no longer hold.
  it('follows the wallet when the account is switched in Phantom', async () => {
    const provider = installProvider()
    const wallet = await mountWallet()
    await wallet.restore()
    expect(wallet.address.value).toBe(ADDRESS)

    provider.emit('accountChanged', { toBase58: () => OTHER })
    expect(wallet.address.value).toBe(OTHER)

    provider.emit('disconnect')
    expect(wallet.address.value).toBeNull()
    expect(wallet.connected.value).toBe(false)
  })

  it('reports a refused popup as a rejection rather than a failure', async () => {
    const provider = installProvider()
    // Refused for real: the site stays untrusted, so the silent "trusted now?" check
    // that rescues an unlock-dropped connect is refused too.
    provider.connect.mockRejectedValue(Object.assign(new Error('User rejected'), { code: 4001 }))
    const wallet = await mountWallet()

    expect(await wallet.connect()).toBeNull()
    expect(wallet.error.value).toBe('rejected')
  })
})

// Phantom drops a connect that arrives while it is LOCKED: the person unlocks and
// approves, yet the original promise rejects — often as 4001, which reads as a cancel.
// That made "join the DAO" fail in silence right after unlocking the wallet.
describe('connecting through an unlock', () => {
  it('recovers the connection the person approved while unlocking', async () => {
    const provider = installProvider()
    provider.connect
      .mockRejectedValueOnce(Object.assign(new Error('User rejected the request.'), { code: 4001 }))
      .mockResolvedValueOnce({ publicKey: { toBase58: () => ADDRESS } })

    await expect(connectPhantom(false)).resolves.toBe(ADDRESS)
    // The recovery never opens a second popup: it only asks if the site is trusted now.
    expect(provider.connect).toHaveBeenLastCalledWith({ onlyIfTrusted: true })
  })

  it('still reports a real cancel as a cancel', async () => {
    const provider = installProvider()
    provider.connect.mockRejectedValue(Object.assign(new Error('User rejected the request.'), { code: 4001 }))

    const err = await connectPhantom(false).catch(e => e)
    expect(err).toBeInstanceOf(PayError)
    expect((err as PayError).code).toBe('rejected')
  })
})
