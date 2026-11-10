// Buying a listing. Money moves wallet-to-wallet with no escrow and no cut, which
// makes several of this dialog's rules non-negotiable:
//
//   * THE AMOUNT AND THE PAYEE COME FROM THE SERVER'S QUOTE, never from the card
//     the user clicked. A price rendered from client state is a price an attacker
//     controls.
//   * ONCE THE WALLET SIGNS, THE PURCHASE IS SAFE. The signature is on disk, so an
//     interrupted confirmation RESUMES rather than asking for money again — which
//     is why "verifying" offers no cancel and Pay is dead while a payment is
//     unsettled. Paying twice is the failure this whole state machine prevents.
//   * A ROYALTY SPLIT IS NAMED ON SCREEN. The buyer signs a transfer to people
//     they did not choose; a payment must never disclose its recipients only
//     inside a wallet popup.
//   * ON A PHONE THERE IS NO EXTENSION TO INSTALL. Gating Pay on `installed`
//     alone is what used to leave every phone with a permanently dead button.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CheckoutModal from '~/components/marketplace/CheckoutModal.vue'

interface Payout {
  kind: 'seller' | 'royalty'
  wallet: string
  username?: string
  depth: number
  bps: number
  amountUsdc: number
}
interface Quote { amountUsdc: number, sellerWallet: string, payouts: Payout[] }

interface CheckoutState {
  step: Ref<string>
  quote: Ref<Quote | null>
  error: Ref<string | null>
  signature: Ref<string | null>
  busy: Ref<boolean>
  paidButUnverified: Ref<boolean>
  installed: Ref<boolean>
  canLink: Ref<boolean>
  connected: Ref<boolean>
  chain: Ref<{ cluster: string }>
  start: ReturnType<typeof vi.fn>
  pay: ReturnType<typeof vi.fn>
  settle: ReturnType<typeof vi.fn>
  reset: ReturnType<typeof vi.fn>
  restore: ReturnType<typeof vi.fn>
  loadChain: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    start: vi.fn(async () => {}),
    pay: vi.fn(),
    settle: vi.fn(),
    reset: vi.fn(),
    restore: vi.fn(),
    loadChain: vi.fn(async () => {})
  } as unknown as CheckoutState
}))
state.step = ref('idle')
state.quote = ref<Quote | null>(null)
state.error = ref<string | null>(null)
state.signature = ref<string | null>(null)
state.busy = ref(false)
state.paidButUnverified = ref(false)
state.installed = ref(true)
state.canLink = ref(false)
state.connected = ref(true)
state.chain = ref({ cluster: 'mainnet-beta' })

mockNuxtImport('useSolanaWallet', () => () => ({
  installed: state.installed,
  canLink: state.canLink,
  connected: state.connected,
  chain: state.chain,
  restore: state.restore,
  loadChain: state.loadChain
}))
mockNuxtImport('useMarketplaceCheckout', () => () => ({
  step: state.step,
  quote: state.quote,
  error: state.error,
  signature: state.signature,
  busy: state.busy,
  paidButUnverified: state.paidButUnverified,
  start: state.start,
  pay: state.pay,
  settle: state.settle,
  reset: state.reset
}))

const payout = (over: Partial<Payout> = {}): Payout => ({
  kind: 'seller',
  wallet: 'Seller1111111111111111111111111111111111111',
  username: 'ada',
  depth: 0,
  bps: 10_000,
  amountUsdc: 5,
  ...over
})

const quote = (over: Partial<Quote> = {}): Quote => ({
  amountUsdc: 5,
  sellerWallet: 'Seller1111111111111111111111111111111111111',
  payouts: [payout()],
  ...over
})

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.step.value = 'idle'
  state.quote.value = null
  state.error.value = null
  state.signature.value = null
  state.busy.value = false
  state.paidButUnverified.value = false
  state.installed.value = true
  state.canLink.value = false
  state.connected.value = true
  state.chain.value = { cluster: 'mainnet-beta' }
  vi.clearAllMocks()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(CheckoutModal, {
    props: {
      open: true,
      assetId: 'asset-1',
      kind: 'widget',
      title: 'BTC desk',
      seller: 'ada',
      priceUsdc: 4,
      ...props
    },
    attachTo: document.body,
    global: { stubs: { MarketplaceWalletRow: true, MarketplaceWalletButton: true } }
  })
  mounted.push(wrapper)
  return wrapper
}

/** UiModal teleports its body. */
const body = () => document.body
const button = (label: string) =>
  [...body().querySelectorAll('button')].find(b => b.textContent?.includes(label))

describe('CheckoutModal', () => {
  describe('opening', () => {
    it('quotes the order from the server when it opens', async () => {
      await mount()
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledWith('asset-1'))

      expect(state.restore).toHaveBeenCalled()
      expect(state.loadChain).toHaveBeenCalled()
    })

    // A phone returning from the Phantom app reopens the checkout on a cold load
    // while the listing is still being fetched. Waiting only on `open` means the
    // order is never quoted — and a payment that already happened never settles.
    it('quotes when the asset id arrives after the dialog does', async () => {
      const wrapper = await mount({ assetId: null })
      expect(state.start).not.toHaveBeenCalled()

      await wrapper.setProps({ assetId: 'asset-9' })
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledWith('asset-9'))
    })

    // A close resets the checkout, so reopening is a fresh purchase and has to be
    // re-quoted — a stale quote is a stale price.
    it('re-quotes after a close and reopen', async () => {
      const wrapper = await mount()
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledTimes(1))

      await wrapper.setProps({ open: false })
      expect(state.reset).toHaveBeenCalled()

      await wrapper.setProps({ open: true })
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledTimes(2))
    })

    it('re-quotes when the dialog is pointed at a different listing', async () => {
      const wrapper = await mount()
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledWith('asset-1'))

      await wrapper.setProps({ assetId: 'asset-2' })
      await vi.waitFor(() => expect(state.start).toHaveBeenCalledWith('asset-2'))
    })

    it('clears the checkout when it closes', async () => {
      const wrapper = await mount()
      await wrapper.setProps({ open: false })

      expect(state.reset).toHaveBeenCalled()
    })
  })

  describe('the price', () => {
    // The card's price is a hint until the server speaks; after that the quote is
    // the only number that may be charged or displayed.
    it('shows the card price until the quote lands, then the quote', async () => {
      const wrapper = await mount({ priceUsdc: 4 })
      expect(body().textContent).toContain('4')

      state.quote.value = quote({ amountUsdc: 7 })
      await wrapper.vm.$nextTick()
      expect(body().textContent).toContain('7')
    })

    it('names the payee from the quote, not from the card', async () => {
      const wrapper = await mount()
      state.quote.value = quote({ sellerWallet: 'Payee999999999999999999999999999999999999' })
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Payee9')
      expect(body().textContent).toContain('goes straight from your wallet')
    })

    it('says plainly that nothing is withheld', async () => {
      const wrapper = await mount()
      state.quote.value = quote()
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Nexow takes no cut and never holds your funds')
    })

    it('marks a devnet purchase as devnet', async () => {
      state.chain.value = { cluster: 'devnet' }
      await mount()

      expect(body().textContent).toContain('devnet')
    })
  })

  describe('the royalty split', () => {
    // An original listing pays one person; a breakdown would just restate the
    // line above it.
    it('stays hidden when the sale pays only the seller', async () => {
      const wrapper = await mount()
      state.quote.value = quote()
      await wrapper.vm.$nextTick()

      expect(body().textContent).not.toContain('marketplace.buy.split')
      expect(body().textContent).not.toContain('one transaction')
    })

    // The buyer is signing a transfer to people they did not pick — naming them
    // only inside the wallet popup is not disclosure.
    it('names every recipient and their share when a remake owes royalties', async () => {
      const wrapper = await mount()
      state.quote.value = quote({
        payouts: [
          payout({ kind: 'seller', username: 'ada', amountUsdc: 4 }),
          payout({ kind: 'royalty', username: 'bob', depth: 1, bps: 1500, amountUsdc: 1, wallet: 'Bob1111111111111111111111111111111111111111' })
        ]
      })
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('ada')
      expect(body().textContent).toContain('bob')
      expect(body().textContent).toContain('15')
    })

    // The order on screen has to be the order the transaction pays in, or the
    // disclosure does not describe what is being signed.
    it('lists the seller first, then royalties by lineage depth', async () => {
      const wrapper = await mount()
      state.quote.value = quote({
        payouts: [
          payout({ kind: 'royalty', username: 'far', depth: 3, amountUsdc: 1, wallet: 'Far11111111111111111111111111111111111111' }),
          payout({ kind: 'royalty', username: 'near', depth: 1, amountUsdc: 1, wallet: 'Near1111111111111111111111111111111111111' }),
          payout({ kind: 'seller', username: 'ada', amountUsdc: 3 })
        ]
      })
      await wrapper.vm.$nextTick()

      const rows = [...body().querySelectorAll('.justify-between')]
        .map(el => el.textContent ?? '')
        .filter(text => /ada|near|far/.test(text))
      expect(rows[0]).toContain('ada')
      expect(rows[1]).toContain('near')
      expect(rows[2]).toContain('far')
    })

    // The buyer pays the quoted price once — not the price plus royalties.
    it('says the whole split settles in one transaction', async () => {
      const wrapper = await mount()
      state.quote.value = quote({
        payouts: [payout(), payout({ kind: 'royalty', depth: 1, wallet: 'Bob111111111111111111111111111111111111111' })]
      })
      await wrapper.vm.$nextTick()

      expect(body().textContent).toMatch(/one transaction|same transaction/i)
    })
  })

  describe('paying', () => {
    it('pays through the checkout, at the quoted price', async () => {
      const wrapper = await mount()
      state.quote.value = quote({ amountUsdc: 7 })
      await wrapper.vm.$nextTick()

      button('Pay')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(state.pay).toHaveBeenCalled()
    })

    // Paying before the server has quoted would charge a price this page made up.
    it('cannot pay before the order is quoted', async () => {
      await mount()

      expect(button('Pay')!.hasAttribute('disabled')).toBe(true)
    })

    // The money already left; a second Pay is a second charge.
    it('cannot pay again while a payment is unsettled', async () => {
      const wrapper = await mount()
      state.quote.value = quote()
      state.paidButUnverified.value = true
      await wrapper.vm.$nextTick()

      expect(button('Pay')!.hasAttribute('disabled')).toBe(true)
    })

    // No extension AND no way to reach a wallet app — Pay could never work, so
    // offer the thing that changes that instead.
    it('offers a way to get a wallet rather than a dead Pay button', async () => {
      state.installed.value = false
      state.canLink.value = false
      const wrapper = await mount()

      expect(button('Pay')).toBeUndefined()
      expect(wrapper.findComponent({ name: 'MarketplaceWalletButton' }).exists()).toBe(true)
    })

    // On a phone the payment leaves through the address bar rather than a
    // function call — but it is a payment either way.
    it('offers Pay on a phone that can hand off to the wallet app', async () => {
      state.installed.value = false
      state.canLink.value = true
      const wrapper = await mount()
      state.quote.value = quote()
      await wrapper.vm.$nextTick()

      expect(button('Pay')).toBeDefined()
      expect(button('Pay')!.hasAttribute('disabled')).toBe(false)
    })
  })

  describe('an interrupted confirmation', () => {
    // The signature is on disk. The user's money is gone and the purchase is
    // recoverable — saying so is the difference between "safe" and "robbed".
    it('reassures rather than alarming when payment is sent but unconfirmed', async () => {
      const wrapper = await mount()
      state.paidButUnverified.value = true
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Payment sent')
      expect(body().textContent).toContain('Your money is safe')
      expect(body().textContent).toContain('won’t be charged twice')
    })

    it('offers to finish rather than to pay again', async () => {
      const wrapper = await mount()
      state.signature.value = 'sig-1'
      state.step.value = 'error'
      state.error.value = 'stillPending'
      await wrapper.vm.$nextTick()

      expect(button('Pay')).toBeUndefined()
      button('Finish purchase')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(state.settle).toHaveBeenCalled()
    })

    // A payment the server refused for good can't be finished, so the dialog must not
    // promise that it can (2026-11: the devnet guard's refusal sat under "Your money is
    // safe … Finish the purchase").
    it.each(['testNetwork', 'underpaid', 'signatureUsed', 'royaltyUnpaid'])(
      'drops the reassurance and the Finish button when the server refuses with %s',
      async (code) => {
        const wrapper = await mount()
        state.signature.value = 'sig-1'
        state.paidButUnverified.value = true
        state.step.value = 'error'
        state.error.value = code
        await wrapper.vm.$nextTick()

        expect(body().textContent).not.toContain('Payment sent')
        expect(body().textContent).not.toContain('Your money is safe')
        expect(button('Finish purchase')).toBeUndefined()
        expect(body().textContent).not.toContain('nothing was charged')
        expect(body().querySelector('.text-error')).toBeTruthy()
      }
    )

    it('keeps the reassurance for a retryable confirmation error', async () => {
      const wrapper = await mount()
      state.signature.value = 'sig-1'
      state.paidButUnverified.value = true
      state.step.value = 'error'
      state.error.value = 'verifyFailed'
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Payment sent')
      expect(button('Finish purchase')).toBeTruthy()
    })

    // An error that means "your money is fine, retry the last step" must not be
    // painted like a failed payment.
    it.each(['stillPending', 'verifyFailed', 'notFound'])('softens a %s error', async (code) => {
      const wrapper = await mount()
      state.error.value = code
      await wrapper.vm.$nextTick()

      expect(body().querySelector('.text-warning')).toBeTruthy()
      expect(body().querySelector('.text-error')).toBeNull()
    })

    it('shows a real failure as an error', async () => {
      const wrapper = await mount()
      state.error.value = 'insufficient'
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Not enough USDC')
      expect(body().querySelector('.text-error')).toBeTruthy()
    })

    it('falls back to a generic message for an unknown error code', async () => {
      const wrapper = await mount()
      state.error.value = 'something-new'
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('nothing was charged')
    })

    // There is nothing to cancel once the money has moved; closing just parks it.
    it('cannot be dismissed while work is in flight', async () => {
      const wrapper = await mount()
      state.busy.value = true
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'UiModal' }).props('dismissible')).toBe(false)
      expect(button('Cancel')!.hasAttribute('disabled')).toBe(true)
    })
  })

  describe('when it settles', () => {
    it('tells the caller to install, naming the asset', async () => {
      const wrapper = await mount()
      state.step.value = 'done'
      await wrapper.vm.$nextTick()

      expect(wrapper.emitted('purchased')).toEqual([['asset-1']])
    })

    it('celebrates and offers the transaction', async () => {
      const wrapper = await mount()
      state.step.value = 'done'
      state.signature.value = 'sig-1'
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('It’s yours')
      expect(body().textContent).toContain('BTC desk')
      expect(body().textContent).toContain('View transaction')
    })

    // Nothing left to pay or cancel.
    it('leaves only a close button', async () => {
      const wrapper = await mount()
      state.step.value = 'done'
      await wrapper.vm.$nextTick()

      expect(button('Pay')).toBeUndefined()
      expect(button('Cancel')).toBeUndefined()
      button('Close')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
    })
  })

  describe('the progress rail', () => {
    it.each([
      ['connect', { connected: false }],
      ['pay', { connected: true }],
      ['verify', { connected: true, paid: true }],
      ['done', { connected: true, done: true }]
    ])('highlights %s', async (stage, setup) => {
      const wrapper = await mount()
      state.connected.value = setup.connected
      if ('paid' in setup) state.paidButUnverified.value = true
      if ('done' in setup) state.step.value = 'done'
      await wrapper.vm.$nextTick()

      const labels = ['Wallet', 'Pay', 'Confirm', 'Done']
      const expected = labels[['connect', 'pay', 'verify', 'done'].indexOf(stage)]!
      const current = [...body().querySelectorAll('.ring-inset')]
        .map(el => el.textContent?.trim())
      expect(current).toContain(expected)
    })
  })
})
