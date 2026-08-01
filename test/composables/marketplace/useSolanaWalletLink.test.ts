// The DEEP-LINK half of the wallet — the only way a phone ever reaches Phantom.
// (The provider half, detection and the hand-off URL are covered by
// test/marketplace/phantomWallet.test.ts; this file is the trips that LEAVE the
// page.)
//
// What makes these worth pinning: every one of them is a navigation, so nothing
// throws when it is wrong — the buyer simply lands somewhere that cannot finish
// what they started. The intent parked before leaving is the only memory of WHY
// they left, the return URL decides which page can settle the receipt, and a
// pending answer must be consumed exactly once or two surfaces both act on it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent } from 'vue'
import { useSolanaWallet } from '~/composables/marketplace/useSolanaWallet'
import type { PhantomIntent, PhantomReturn } from '~/marketplace/phantomLink'

const link = vi.hoisted(() => ({
  phantomLinkAddress: vi.fn<() => string | null>(() => null),
  rememberIntent: vi.fn<(i: PhantomIntent) => void>(),
  clearPhantomLink: vi.fn(),
  connectUrl: vi.fn((cluster: string, ret: string, origin: string) => `phantom:connect?c=${cluster}&r=${encodeURIComponent(ret)}&o=${encodeURIComponent(origin)}`),
  returnUrl: vi.fn((action: string, target?: string) => `https://nexow.test/return?a=${action}${target ? `&t=${encodeURIComponent(target)}` : ''}`),
  signAndSendUrl: vi.fn((tx: string, ret: string) => `phantom:sign?tx=${tx}&r=${encodeURIComponent(ret)}`),
  signMessageUrl: vi.fn((msg: string, ret: string) => `phantom:msg?m=${encodeURIComponent(msg)}&r=${encodeURIComponent(ret)}`)
}))

const solana = vi.hoisted(() => ({
  buildTransferForLink: vi.fn(async () => 'BASE64TX'),
  connectPhantom: vi.fn(async () => 'WALLET1'),
  disconnectPhantom: vi.fn(async () => {}),
  hasPhantom: vi.fn(() => false),
  isMobileBrowser: vi.fn(() => true),
  waitForPhantom: vi.fn(async () => null),
  watchPhantomAccount: vi.fn(() => () => {}),
  phantomBrowseUrl: vi.fn(() => 'https://phantom.app/ul/browse/x')
}))

vi.mock('~/marketplace/phantomLink', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/marketplace/phantomLink')>()),
  ...link
}))
vi.mock('~/marketplace/solana', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/marketplace/solana')>()),
  ...solana
}))

const fetchMock = vi.fn(async (_url: string): Promise<unknown> => ({
  cluster: 'devnet',
  usdcMint: 'DEVMINT',
  currency: 'USDC'
}))
vi.stubGlobal('$fetch', fetchMock)

/** Where the page was sent, instead of actually navigating. */
let navigatedTo: string[] = []

type Wallet = ReturnType<typeof useSolanaWallet>
let api: Wallet | null = null
async function wallet(): Promise<Wallet> {
  if (api) return api
  const Host = defineComponent({
    setup() {
      api = useSolanaWallet()
      return () => null
    }
  })
  await mountSuspended(Host)
  return api!
}

const PAY = {
  orderId: 'o1',
  assetId: 'asset-9',
  title: 'A widget',
  sellerWallet: 'SELLER',
  amount: 12.5,
  mint: 'MINT'
}

describe('useSolanaWallet — leaving for the Phantom app', () => {
  beforeEach(async () => {
    const w = await wallet()
    w.address.value = null
    w.error.value = null
    w.connecting.value = false
    w.linkReturn.value = null
    // `chain` is app-wide state; a devnet answer from one case must not become
    // the next case's starting point.
    w.chain.value = { cluster: 'mainnet-beta', usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', currency: 'USDC' }
    useState<boolean>('nexow-wallet-chain-loaded').value = false
    useState<boolean>('nexow-wallet-installed').value = false
    useState<boolean>('nexow-wallet-mobile').value = true
    navigatedTo = []
    vi.clearAllMocks()
    link.phantomLinkAddress.mockReturnValue(null)
    solana.buildTransferForLink.mockResolvedValue('BASE64TX')
    fetchMock.mockResolvedValue({ cluster: 'devnet', usdcMint: 'DEVMINT', currency: 'USDC' })

    // happy-dom would try to navigate; record the destination instead.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        origin: 'https://nexow.test',
        href: '',
        get assign() { return (u: string) => navigatedTo.push(u) }
      }
    })
    Object.defineProperty(window.location, 'href', {
      configurable: true,
      get: () => navigatedTo.at(-1) ?? '',
      set: (u: string) => { navigatedTo.push(u) }
    })
  })

  describe('chain settings', () => {
    it('reads the deployment’s cluster and mint once', async () => {
      const w = await wallet()

      expect(await w.loadChain()).toEqual({ cluster: 'devnet', usdcMint: 'DEVMINT', currency: 'USDC' })
      expect(w.chain.value.usdcMint).toBe('DEVMINT')

      await w.loadChain()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    // A config read that fails must not block a purchase on the cluster almost
    // every deployment actually runs.
    it('keeps the mainnet defaults when the config read fails', async () => {
      fetchMock.mockRejectedValue(new Error('offline'))
      const w = await wallet()

      const chain = await w.loadChain()
      expect(chain.cluster).toBe('mainnet-beta')
      expect(chain.usdcMint).toMatch(/^EPjFWdd5/)
    })

    it('ignores a config response with no mint', async () => {
      fetchMock.mockResolvedValue({ cluster: 'devnet' })
      const w = await wallet()

      expect((await w.loadChain()).cluster).toBe('mainnet-beta')
    })
  })

  describe('linkConnect', () => {
    it('parks the intent, then leaves for the wallet', async () => {
      const w = await wallet()

      await w.linkConnect()

      expect(link.rememberIntent).toHaveBeenCalledWith(expect.objectContaining({ action: 'connect' }))
      expect(link.connectUrl).toHaveBeenCalledWith('devnet', expect.any(String), 'https://nexow.test')
      expect(navigatedTo.at(-1)).toContain('phantom:connect')
    })

    // Phantom will not sign anything without a session, so paying from a phone
    // that has never linked is TWO trips. `resume` is what lets the second one
    // start by itself instead of stranding someone on a page that forgot why
    // they are there.
    it('carries what the connection was for across the trip', async () => {
      const w = await wallet()

      await w.linkConnect('https://nexow.test/?market=asset-9', 'pay', 'asset-9')

      expect(link.rememberIntent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'connect', resume: 'pay', assetId: 'asset-9' })
      )
      expect(link.returnUrl).toHaveBeenCalledWith('connect', 'https://nexow.test/?market=asset-9')
    })

    it('omits resume and asset when there is nothing to resume', async () => {
      const w = await wallet()
      await w.linkConnect()

      const intent = link.rememberIntent.mock.calls[0]![0]
      expect('resume' in intent).toBe(false)
      expect('assetId' in intent).toBe(false)
    })
  })

  describe('connect on a phone with no provider', () => {
    // The caller has nothing left to do — the page is leaving.
    it('navigates and resolves null', async () => {
      const w = await wallet()

      expect(await w.connect()).toBeNull()
      expect(navigatedTo.at(-1)).toContain('phantom:connect')
      expect(solana.connectPhantom).not.toHaveBeenCalled()
    })

    // Left busy on the way out: the button stays pressed for the moment between
    // the tap and the app switch.
    it('stays busy while the app switch happens', async () => {
      const w = await wallet()
      await w.connect()
      expect(w.connecting.value).toBe(true)
    })

    it('clears the busy flag and reports the failure when the hand-off throws', async () => {
      // Once, so the thrown URL cannot leak into the cases that follow.
      link.connectUrl.mockImplementationOnce(() => { throw new Error('bad url') })
      const w = await wallet()

      expect(await w.connect()).toBeNull()
      expect(w.connecting.value).toBe(false)
      expect(w.error.value).toBe('failed')
    })

    it('is a no-op while a connect is already in flight', async () => {
      const w = await wallet()
      w.connecting.value = true
      w.address.value = 'ALREADY'

      expect(await w.connect()).toBe('ALREADY')
      expect(navigatedTo).toEqual([])
    })
  })

  describe('payViaLink', () => {
    // No session yet: go get one, and carry the reason so the payment resumes
    // by itself on the way back.
    it('detours through a connect when there is no linked wallet', async () => {
      const w = await wallet()

      await w.payViaLink(PAY)

      expect(solana.buildTransferForLink).not.toHaveBeenCalled()
      expect(link.rememberIntent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'connect', resume: 'pay', assetId: 'asset-9' })
      )
      expect(navigatedTo.at(-1)).toContain('phantom:connect')
    })

    it('builds the transfer for the linked payer and sends it', async () => {
      link.phantomLinkAddress.mockReturnValue('PAYER1')
      const w = await wallet()

      await w.payViaLink(PAY)

      expect(solana.buildTransferForLink).toHaveBeenCalledWith(
        { sellerWallet: 'SELLER', amount: 12.5, orderId: 'o1', mint: 'MINT' },
        'PAYER1'
      )
      expect(link.signAndSendUrl).toHaveBeenCalledWith('BASE64TX', expect.any(String))
      expect(navigatedTo.at(-1)).toContain('phantom:sign')
    })

    // The receipt is settled by the LISTING page, because that page always knows
    // how to reopen the checkout. Returning to wherever the buyer happened to be
    // would make "you paid, now what?" depend on the last card they scrolled past.
    it('comes back to the listing, not to wherever the buyer was', async () => {
      link.phantomLinkAddress.mockReturnValue('PAYER1')
      const w = await wallet()

      await w.payViaLink(PAY)

      const [action, target] = link.returnUrl.mock.calls.at(-1)!
      expect(action).toBe('pay')
      expect(target).toContain('asset-9')
    })

    // The intent is the only memory of the purchase across the trip.
    it('parks the order so the return can settle it', async () => {
      link.phantomLinkAddress.mockReturnValue('PAYER1')
      const w = await wallet()

      await w.payViaLink(PAY)

      expect(link.rememberIntent).toHaveBeenCalledWith(expect.objectContaining({
        action: 'pay',
        orderId: 'o1',
        assetId: 'asset-9',
        title: 'A widget'
      }))
    })

    // A transfer that cannot be built must not park an intent claiming a payment
    // is in flight.
    it('does not leave when the transfer cannot be built', async () => {
      link.phantomLinkAddress.mockReturnValue('PAYER1')
      solana.buildTransferForLink.mockRejectedValue(new Error('no balance'))
      const w = await wallet()

      await expect(w.payViaLink(PAY)).rejects.toThrow('no balance')
      expect(link.rememberIntent).not.toHaveBeenCalled()
      expect(navigatedTo).toEqual([])
    })
  })

  describe('signMessageViaLink', () => {
    it('detours through a connect when there is no linked wallet', async () => {
      const w = await wallet()

      await w.signMessageViaLink('terms text', 'SELLER', 2)

      expect(link.signMessageUrl).not.toHaveBeenCalled()
      expect(link.rememberIntent).toHaveBeenCalledWith(expect.objectContaining({ action: 'connect', resume: 'terms' }))
    })

    it('sends the message and remembers which terms version was signed', async () => {
      link.phantomLinkAddress.mockReturnValue('SELLER')
      const w = await wallet()

      await w.signMessageViaLink('terms text', 'SELLER', 2)

      expect(link.rememberIntent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'terms', wallet: 'SELLER', version: 2 })
      )
      expect(link.signMessageUrl).toHaveBeenCalledWith('terms text', expect.any(String))
      expect(navigatedTo.at(-1)).toContain('phantom:msg')
    })
  })

  describe('the wallet’s answer', () => {
    const answer = (action: PhantomReturn['action']): PhantomReturn =>
      ({ action, intent: null, signature: 'SIG' })

    // Consuming it is the point: two surfaces must never both act on one reply.
    it('is handed over exactly once', async () => {
      const w = await wallet()
      w.linkReturn.value = answer('pay')

      expect(w.takeLinkReturn('pay')).toMatchObject({ action: 'pay' })
      expect(w.takeLinkReturn('pay')).toBeNull()
      expect(w.linkReturn.value).toBeNull()
    })

    // The checkout must not swallow the connect reply the share dialog is
    // waiting for.
    it('is left alone for a surface waiting on a different action', async () => {
      const w = await wallet()
      w.linkReturn.value = answer('connect')

      expect(w.takeLinkReturn('pay')).toBeNull()
      expect(w.linkReturn.value).toMatchObject({ action: 'connect' })
    })

    it('is null when nothing is pending', async () => {
      const w = await wallet()
      expect(w.takeLinkReturn('terms')).toBeNull()
    })
  })

  describe('disconnect', () => {
    // A linked wallet has no provider to tell — forgetting the session IS the
    // disconnect, and skipping it silently reuses it on the next connect.
    it('forgets the deep-link session as well as the provider', async () => {
      const w = await wallet()
      w.address.value = 'WALLET1'
      w.error.value = 'failed'

      await w.disconnect()

      expect(solana.disconnectPhantom).toHaveBeenCalled()
      expect(link.clearPhantomLink).toHaveBeenCalled()
      expect(w.address.value).toBeNull()
      expect(w.error.value).toBeNull()
    })
  })

  describe('restore', () => {
    it('does nothing when an address is already known', async () => {
      const w = await wallet()
      w.address.value = 'WALLET1'

      await w.restore()
      expect(solana.waitForPhantom).not.toHaveBeenCalled()
    })

    // In Phantom's in-app browser the provider and the page race; a silent
    // reconnect that loses that race looks like the wallet you are standing
    // inside isn't there.
    it('waits for a late provider, then reconnects silently', async () => {
      solana.waitForPhantom.mockResolvedValue({ isPhantom: true } as never)
      const w = await wallet()

      await w.restore()

      expect(solana.waitForPhantom).toHaveBeenCalledWith(1500)
      expect(solana.connectPhantom).toHaveBeenCalledWith(true)
      expect(w.address.value).toBe('WALLET1')
      expect(w.installed.value).toBe(true)
    })

    // No provider at all: a deep-link session established on an earlier page
    // load is still a connected wallet.
    it('falls back to a live deep-link session', async () => {
      solana.waitForPhantom.mockResolvedValue(null)
      link.phantomLinkAddress.mockReturnValue('LINKED1')
      const w = await wallet()

      await w.restore()

      expect(w.address.value).toBe('LINKED1')
      expect(solana.connectPhantom).not.toHaveBeenCalled()
    })
  })

  describe('viaLink', () => {
    it('is true exactly when there is an address but no provider here', async () => {
      const w = await wallet()
      expect(w.viaLink.value).toBe(false)

      w.address.value = 'LINKED1'
      expect(w.viaLink.value).toBe(true)

      w.installed.value = true
      expect(w.viaLink.value).toBe(false)
    })
  })
})
