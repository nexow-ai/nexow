import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ShareAssetModal from '~/components/marketplace/ShareAssetModal.vue'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { MyListing } from '~/composables/marketplace/useMarketplaceAssets'
import { TERMS_VERSION } from '~/marketplace/terms'

// Hoisted: vi.mock factories run before imports, so they cannot close over TERMS_VERSION.
const sellerIdentity = vi.hoisted(() => ({
  payoutWallet: null as string | null,
  // Keep in lockstep with TERMS_VERSION — paid publish requires a current acceptance.
  termsVersion: 2,
  termsWallet: null as string | null,
  termsSignedAt: null as string | null,
  termsSigned: true
}))

// The author's own listings: what an update of a paid widget is checked against.
const market = vi.hoisted(() => ({ myListings: vi.fn() }))
mockNuxtImport('useMarketplaceAssets', () => () => market)

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({
    profile: ref({ default_post_visibility: 'public' }),
    // Marketplace identity is no longer part of the profile row (0138) — it comes
    // back from my_marketplace_identity(), scoped to the caller.
    marketplaceIdentity: ref(sellerIdentity),
    user: ref({ id: 'u1' })
  })
}))

// The one share dialog, for everything shareable. Two properties it must never lose:
//
//   CREDIT — before anything ships, it states whether this is a new version of your
//   own asset or a REMAKE of somebody else's, and who the lineage credits.
//
//   MONEY — a price is refused server-side without an address to pay, so the dialog
//   makes the payout wallet part of setting a price rather than a later surprise,
//   and free stays the default.
//
// Identity, timestamp and version are stamped by the server; the dialog collects
// only discovery metadata, the destination and the price.
//
// The modal teleports its body to document.body.
const origin = (over: Partial<AssetOrigin> = {}): AssetOrigin => ({
  kind: 'screen',
  assetId: 'a2',
  rootId: 'a1',
  version: 2,
  authorId: 'u1',
  authorUsername: 'alice',
  originAuthorUsername: 'alice',
  installedAt: 1,
  ...over
})

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(ShareAssetModal, {
    props: { open: true, kind: 'screen', title: 'BTC desk', widgetCount: 3, ...props },
    global: { stubs: { MarketplaceSellerSetupModal: true } }
  })
}

const bodyText = () => document.body.textContent ?? ''
const buttons = () => [...document.body.querySelectorAll('button')]
const inputs = () => [...document.body.querySelectorAll('input')] as HTMLInputElement[]

function click(label: string) {
  const button = buttons().find((b) => (b.textContent ?? '').trim() === label)
    ?? buttons().find((b) => (b.textContent ?? '').includes(label))
  if (!button) throw new Error(`no button matching ${label}`)
  button.dispatchEvent(new Event('click'))
}

/** The dialog is form → review → publish; tests target the final publish step. */
async function publishFromForm(wrapper: Awaited<ReturnType<typeof mount>>) {
  click('Review')
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
  click('Publish')
}

/** A widget's Sell dialog: a one-tap price → review → list. Needs a payout wallet. */
async function sellFromForm(wrapper: Awaited<ReturnType<typeof mount>>, price = '20') {
  click(price)
  await wrapper.vm.$nextTick()
  click('Review')
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
  click(`List for ${price} USDC`)
}

async function settle(wrapper: Awaited<ReturnType<typeof mount>>) {
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
}

function type(input: HTMLInputElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event('input'))
}

beforeEach(() => {
  market.myListings.mockReset()
  market.myListings.mockResolvedValue([])
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MarketplaceShareAssetModal', () => {
  // Guard the hoisted stub against a TERMS_VERSION bump that would silently
  // re-block every paid-publish test behind seller setup.
  it('stubs seller terms at the current TERMS_VERSION', () => {
    expect(sellerIdentity.termsVersion).toBe(TERMS_VERSION)
  })

  it('summarizes a first publication with no lineage banner', async () => {
    await mount()
    expect(bodyText()).toContain('BTC desk')
    expect(bodyText()).toContain('3 widgets')
    expect(bodyText()).not.toContain('Remake of')
    expect(bodyText()).not.toContain('Update of your')
  })

  it('summarizes a workspace by its screens and widgets', async () => {
    await mount({ kind: 'workspace', title: 'Trading', widgetCount: 7, screenCount: 2 })
    expect(bodyText()).toContain('2 screens')
    expect(bodyText()).toContain('7 widgets')
  })

  it('names the creator the lineage credits when republishing someone else’s work', async () => {
    await mount({ origin: origin({ authorUsername: 'bob', originAuthorUsername: 'alice' }), originIsMine: false })
    expect(bodyText()).toContain('Remake of @bob')
    expect(bodyText()).toContain('v2')
    expect(bodyText()).toContain('@alice')
  })

  it('reads as an update — not a remake — when the parent version is your own', async () => {
    await mount({ origin: origin(), originIsMine: true })
    expect(bodyText()).toContain('Update of your v2')
    expect(bodyText()).not.toContain('Remake of')
  })

  it('says where it goes: marketplace and community feed, both on by default', async () => {
    await mount()
    expect(bodyText()).toContain('List in the Marketplace')
    expect(bodyText()).toContain('Share to community')
    expect(bodyText()).toContain('Public')
  })

  it('emits the reviewed metadata free by default, with tags normalized', async () => {
    const wrapper = await mount({
      description: 'A three-widget desk',
      category: 'markets',
      tags: ['btc', 'desk']
    })

    click('How people find it')
    await wrapper.vm.$nextTick()

    type(inputs().find((i) => i.value.includes('btc'))!, ' #BTC, desk ; Desk, eth ')
    await wrapper.vm.$nextTick()

    await publishFromForm(wrapper)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      description: 'A three-widget desk',
      category: 'markets',
      // deduped, lowercased, '#' stripped
      tags: ['btc', 'desk', 'eth'],
      // Both destinations are on by default.
      listInMarketplace: true,
      shareToFeed: true,
      feedVisibility: 'public',
      // Free unless someone actually sets a price.
      priceUsdc: 0,
      sellerWallet: ''
    })
  })

  it('emits the price and the payout wallet once a price is set', async () => {
    const wallet = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    const wrapper = await mount({ savedWallet: wallet })

    click('Paid')
    await wrapper.vm.$nextTick()

    // A preset is the one-tap path most listings take.
    click('20')
    await wrapper.vm.$nextTick()

    await publishFromForm(wrapper)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      priceUsdc: 20,
      sellerWallet: wallet
    })
  })

  it('refuses to publish a priced listing with nowhere to send the money', async () => {
    const wrapper = await mount()

    click('Paid')
    await wrapper.vm.$nextTick()
    click('20')
    await wrapper.vm.$nextTick()

    click('Review')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('publish')).toBeFalsy()
  })

  // Connecting a wallet is one click and cannot be mistyped, so it is the path the
  // dialog puts in front of you. Typing an address is still possible — a hardware
  // wallet or a treasury can't be connected from this browser — but it is folded
  // away, because a hand-typed payout address is the one field here where a typo
  // silently redirects every future sale.
  it('asks you to connect rather than to type an address', async () => {
    // A browser with a wallet in it — which is the situation the one-click path
    // exists for. Without one the row correctly offers to go and get Phantom.
    ;(window as unknown as { phantom?: unknown }).phantom = {
      solana: { isPhantom: true, connect: () => {}, disconnect: () => {}, signAndSendTransaction: () => {} }
    }
    useState('nexow-wallet-installed').value = true

    const wrapper = await mount()

    click('Paid')
    await wrapper.vm.$nextTick()

    expect(bodyText()).toContain('Connect Phantom')
    expect(document.body.querySelector('input[placeholder="Your Solana address"]')).toBeNull()

    click('Enter an address by hand')
    await wrapper.vm.$nextTick()

    expect(document.body.querySelector('input[placeholder="Your Solana address"]')).not.toBeNull()

    delete (window as unknown as { phantom?: unknown }).phantom
    useState('nexow-wallet-installed').value = false
  })

  it('refuses a priced listing whose wallet is not a Solana address', async () => {
    const wrapper = await mount()

    click('Paid')
    await wrapper.vm.$nextTick()
    click('20')
    await wrapper.vm.$nextTick()

    // The address field lives behind the disclosure now — connecting is the path,
    // typing is the escape hatch.
    click('Enter an address by hand')
    await wrapper.vm.$nextTick()

    // The likeliest wrong paste. (Targeted by placeholder: the tags field sits
    // after the wallet in the DOM, so "the last input" is the wrong one.)
    const walletInput = document.body.querySelector<HTMLInputElement>(
      'input[placeholder="Your Solana address"]'
    )!
    type(walletInput, '0x71C7656EC7ab88b098defB751B7401B5f6d8976F')
    await wrapper.vm.$nextTick()

    click('Review')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('publish')).toBeFalsy()
    expect(bodyText()).toContain('doesn’t look like a Solana address')
  })

  it('explains why a paid listing skips the feed instead of silently dropping it', async () => {
    const wrapper = await mount()
    click('Paid')
    await wrapper.vm.$nextTick()
    expect(bodyText()).toContain('Paid listings aren’t announced on the feed')
  })

  it('explains why a bot has no feed post at all', async () => {
    await mount({ kind: 'bot', title: 'Funding alert', widgetCount: 0, summary: 'Every 15m' })
    expect(bodyText()).toContain('The community feed has no card for this yet')
  })
})

// How much of a widget travels is the author's call, and the dialog's job is to make
// that call visible and narrow by default. Publishing your own words is not something
// anyone should discover having done.
describe('MarketplaceShareAssetModal · how much of it travels', () => {
  const wallet = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  const widget = (props: Record<string, unknown> = {}) =>
    mount({ kind: 'widget', title: 'BTC chart', widgetCount: 1, versionCount: 6, chatCount: 4, savedWallet: wallet, ...props })

  it('offers all three shapes when the widget has a history and a thread', async () => {
    await widget()
    expect(bodyText()).toContain('How much of it travels')
    expect(bodyText()).toContain('Public')
    expect(bodyText()).toContain('Source')
    expect(bodyText()).toContain('Compiled')
    expect(bodyText()).toContain('All versions')
  })

  // 'Public' IS "with the conversation". Offering it for a widget that has no
  // conversation would name a shape the payload cannot take.
  it('drops the public shape when there is no conversation to publish', async () => {
    await widget({ chatCount: 0 })
    expect(bodyText()).toContain('Compiled')
    expect(bodyText()).not.toContain('The code and the build conversation')
  })

  it('publishes the head alone, and none of the words, unless asked', async () => {
    const wrapper = await widget()
    await sellFromForm(wrapper)
    await settle(wrapper)

    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      scope: { versions: 'latest', chat: false }
    })
  })

  it('carries the choice through the review screen to the emit', async () => {
    const wrapper = await widget()

    click('Public')
    await wrapper.vm.$nextTick()
    click('All versions')
    await wrapper.vm.$nextTick()
    click('20')
    await wrapper.vm.$nextTick()

    // Said out loud on the way past, because neither can be taken back.
    click('Review')
    await settle(wrapper)
    expect(bodyText()).toContain('All 6 versions travel')
    expect(bodyText()).toContain('build conversation travels with it')

    click('List for 20 USDC')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      scope: { versions: 'all', chat: true }
    })
  })

  // Compiling is a real decision even for a widget with one version and no thread —
  // it is the difference between handing over source and handing over a program — so
  // the section stays, with only the options that mean something in it.
  it('still offers source vs compiled for a one-version widget with no thread', async () => {
    await widget({ versionCount: 1, chatCount: 0 })
    expect(bodyText()).toContain('How much of it travels')
    expect(bodyText()).toContain('Compiled')
    expect(bodyText()).not.toContain('All versions')
  })

  it('collapses the other choices when compiled is picked, and says so at review', async () => {
    const wrapper = await widget()

    click('Compiled')
    await wrapper.vm.$nextTick()
    // Nothing left to ask: one version, no words.
    expect(bodyText()).not.toContain('All versions')

    click('20')
    await wrapper.vm.$nextTick()
    click('Review')
    await settle(wrapper)
    expect(bodyText()).toContain('One compiled version travels')

    click('List for 20 USDC')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      scope: { versions: 'latest', chat: false, compiled: true }
    })
  })

  it('never offers it for a kind that has no versions or thread', async () => {
    await mount()
    expect(bodyText()).not.toContain('How much of it travels')
  })
})

describe('MarketplaceShareAssetModal · the shelf switch (screens and the other kinds)', () => {
  const priceSlot = () => document.body.querySelector('[data-slot="pricing"]')
  const marketplaceSwitch = () =>
    document.body.querySelector<HTMLButtonElement>('[aria-label="List in the Marketplace"]')

  it('folds the price away when the shelf is switched off, and brings it back', async () => {
    const wrapper = await mount()

    expect(priceSlot()?.classList.contains('publish-slot--open')).toBe(true)
    expect(marketplaceSwitch()).not.toBeNull()

    marketplaceSwitch()!.click()
    await wrapper.vm.$nextTick()

    expect(priceSlot()?.classList.contains('publish-slot--open')).toBe(false)

    marketplaceSwitch()!.click()
    await wrapper.vm.$nextTick()

    expect(priceSlot()?.classList.contains('publish-slot--open')).toBe(true)
  })

  it('emits a feed-only share after the shelf is switched off', async () => {
    const wrapper = await mount()

    marketplaceSwitch()!.click()
    await wrapper.vm.$nextTick()

    await publishFromForm(wrapper)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      listInMarketplace: false,
      shareToFeed: true,
      priceUsdc: 0,
      royaltyBps: 0
    })
  })
})

// For a widget this dialog is the marketplace icon's SELL dialog and nothing else. The
// free post is the community icon's own modal, so there is no free shelf listing and
// no paid feed post here: the door already said which this is.
describe('MarketplaceShareAssetModal · selling a widget', () => {
  const wallet = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  const widget = (props: Record<string, unknown> = {}) =>
    mount({ kind: 'widget', title: 'BTC chart', widgetCount: 1, versionCount: 3, chatCount: 2, ...props })
  const hasButton = (label: string) => buttons().some((b) => (b.textContent ?? '').trim() === label)

  it('asks only what a sale needs: no destination switches, no Free option', async () => {
    await widget()

    expect(bodyText()).toContain('Sell BTC chart on the Marketplace')
    expect(document.body.querySelector('[aria-label="List in the Marketplace"]')).toBeNull()
    expect(bodyText()).not.toContain('Share to community')
    expect(hasButton('Free')).toBe(false)
    expect(document.body.querySelector('[data-slot="pricing"]')?.classList.contains('publish-slot--open')).toBe(true)
    expect(document.body.querySelector('input[aria-label="Price"]')).not.toBeNull()
    // The DAO fee is the buyer's surcharge, never a cut of the seller's price.
    expect(bodyText()).toContain('buyers pay it on top')
  })

  it('lists it for a price, on the shelf only, after a review', async () => {
    const wrapper = await widget({ savedWallet: wallet })

    click('20')
    await settle(wrapper)
    click('Review')
    await settle(wrapper)
    expect(bodyText()).toContain('goes live in the Marketplace')
    expect(bodyText()).toContain('no escrow')

    click('List for 20 USDC')
    await settle(wrapper)

    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      listInMarketplace: true,
      shareToFeed: false,
      body: '',
      priceUsdc: 20,
      sellerWallet: wallet
    })
  })

  it('holds a sale with no price, or nowhere to send the money', async () => {
    const wrapper = await widget()

    click('Review')
    await settle(wrapper)
    expect(hasButton('List for 0 USDC')).toBe(false)

    click('20')
    await settle(wrapper)
    click('Review')
    await settle(wrapper)
    expect(hasButton('List for 20 USDC')).toBe(false)
    expect(wrapper.emitted('publish')).toBeFalsy()
  })

  // A website widget is someone else's page in a frame: nothing original to sell. The
  // canvas and library refuse before this opens; the dialog refuses too, and says why.
  it('refuses to list a website widget, and says why', async () => {
    const wrapper = await widget({ isWebsite: true, title: 'example.com', savedWallet: wallet })

    expect(bodyText()).toContain('nothing of yours to sell')
    expect(document.body.querySelector('[data-slot="pricing"]')?.classList.contains('publish-slot--open')).toBe(false)
    click('Review')
    await settle(wrapper)
    expect(wrapper.emitted('publish')).toBeFalsy()
  })
})

// Selling an update of your own PAID widget starts from the terms the version being
// updated sells on, read from your own listings, so a reprice is followed too.
describe('MarketplaceShareAssetModal · selling an update of a paid widget', () => {
  const wallet = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  const mine = origin({ kind: 'widget', assetId: 'a2', rootId: 'a1', version: 2 })
  const listing = (over: Partial<MyListing> = {}): MyListing => ({
    assetId: 'a2',
    kind: 'widget',
    rootId: 'a1',
    version: 2,
    title: 'BTC chart',
    category: 'markets',
    priceUsdc: 20,
    sellerWallet: wallet,
    installCount: 0,
    unlisted: false,
    publishedAt: '2026-11-01T00:00:00Z',
    salesCount: 3,
    earnedUsdc: 60,
    royaltyBps: 1000,
    ...over
  })
  const widget = async (props: Record<string, unknown> = {}) => {
    const wrapper = await mount({
      kind: 'widget',
      title: 'BTC chart',
      widgetCount: 1,
      versionCount: 3,
      chatCount: 0,
      origin: mine,
      originIsMine: true,
      ...props
    })
    // The listing lookup resolves after mount.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await settle(wrapper)
    return wrapper
  }
  const priceInput = () => document.body.querySelector<HTMLInputElement>('input[aria-label="Price"]')

  it('starts from the price, wallet and royalty the updated version sells on', async () => {
    market.myListings.mockResolvedValue([listing()])
    const wrapper = await widget()

    expect(priceInput()?.value).toBe('20')
    click('Review')
    await settle(wrapper)
    click('List for 20 USDC')
    await settle(wrapper)

    expect(wrapper.emitted('publish')![0]![0]).toMatchObject({
      listInMarketplace: true,
      priceUsdc: 20,
      sellerWallet: wallet,
      royaltyBps: 1000
    })
  })

  it('falls back to the newest listing of the lineage when the exact version is not found', async () => {
    market.myListings.mockResolvedValue([listing({ assetId: 'a9', version: 4, priceUsdc: 35 })])
    await widget()

    expect(priceInput()?.value).toBe('35')
  })

  it('starts empty when the version it updates is free', async () => {
    market.myListings.mockResolvedValue([listing({ priceUsdc: 0 })])
    await widget()

    expect(priceInput()?.value).toBe('')
  })

  it('never looks up a listing for a remake of someone else’s widget', async () => {
    await widget({ origin: origin({ kind: 'widget', authorId: 'u2', authorUsername: 'bob' }), originIsMine: false })

    expect(market.myListings).not.toHaveBeenCalled()
    expect(priceInput()?.value).toBe('')
  })
})

describe('MarketplaceShareAssetModal · where a widget is filed', () => {
  const radios = () => [...document.body.querySelectorAll('[data-testid="publish-category"] [role="radio"]')] as HTMLElement[]
  const radio = (label: string) => radios().find((r) => (r.textContent ?? '').includes(label))!

  it('asks for the category in plain sight, not folded into the details', async () => {
    await mount({ kind: 'widget', title: 'Ticker', widgetCount: 1, category: 'markets' })

    expect(radios()).toHaveLength(11)
    expect(document.body.querySelector('[data-slot="details"] [data-testid="publish-category"]')).toBeNull()
    expect(radio('Markets').getAttribute('aria-checked')).toBe('true')
    // The model's pick wears the sparkle.
    expect(radio('Markets').querySelector('[aria-label="Suggested"]')).not.toBeNull()
  })

  it('opens a legacy category under its catalogue chip', async () => {
    await mount({ kind: 'widget', title: 'Dice', widgetCount: 1, category: 'games' })
    expect(radio('Fun').getAttribute('aria-checked')).toBe('true')
  })

  it('marks no suggestion when the author already chose it', async () => {
    await mount({ kind: 'widget', title: 'Ticker', widgetCount: 1, category: 'trading', categoryByAuthor: true })
    expect(radio('Trading').getAttribute('aria-checked')).toBe('true')
    expect(document.body.querySelector('[data-testid="publish-category"] [aria-label="Suggested"]')).toBeNull()
  })

  it('takes a suggestion that lands after the dialog opened, unless the author already picked', async () => {
    const wrapper = await mount({ kind: 'widget', title: 'Ticker', widgetCount: 1, categoryPending: true })
    expect(radio('Other').getAttribute('aria-checked')).toBe('true')

    await wrapper.setProps({ category: 'news', categoryPending: false })
    expect(radio('News').getAttribute('aria-checked')).toBe('true')

    radio('Fun').dispatchEvent(new Event('click'))
    await wrapper.vm.$nextTick()
    await wrapper.setProps({ category: 'data' })
    expect(radio('Fun').getAttribute('aria-checked')).toBe('true')
  })

  it('keeps the select for kinds that are not widgets', async () => {
    await mount()
    expect(document.body.querySelector('[data-testid="publish-category"]')).toBeNull()
  })
})

describe('MarketplaceShareAssetModal · how people find it', () => {
  const detailsSlot = () => document.body.querySelector('[data-slot="details"]')
  const detailsToggle = () =>
    buttons().find((b) => (b.textContent ?? '').includes('How people find it'))

  it('starts folded, with a chip that reads back what is already filled', async () => {
    await mount({ tags: ['btc'] })

    expect(detailsToggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(detailsSlot()?.classList.contains('publish-slot--open')).toBe(false)
    expect(detailsSlot()?.hasAttribute('inert')).toBe(true)
    expect(detailsToggle()?.textContent).toContain('#btc')
  })

  it('hints at description, category and tags when nothing is filled', async () => {
    await mount()

    expect(detailsToggle()?.textContent).toContain('Description, category and tags')
  })

  it('opens the fields when the header is clicked', async () => {
    const wrapper = await mount()

    detailsToggle()!.click()
    await wrapper.vm.$nextTick()

    expect(detailsToggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(detailsSlot()?.classList.contains('publish-slot--open')).toBe(true)
    expect(detailsSlot()?.hasAttribute('inert')).toBe(false)
  })
})

// The review step lists the irreversible facts of what is about to be published.
describe('MarketplaceShareAssetModal · the review step', () => {
  const wallet = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

  it('says a free screen is listed, free, permanent and announced to the feed', async () => {
    const wrapper = await mount()
    click('Review')
    await settle(wrapper)
    const text = bodyText()
    expect(text).toContain('It goes live in the Marketplace')
    expect(text).toContain('It is free')
    expect(text).toContain('Published versions are permanent')
    expect(text).toContain('A post announcing it goes to the community feed')
    expect(text).not.toContain('no escrow')
    expect(text).not.toContain('credited as a remake')
  })

  it('states a sale: what travels, the price and wallet, and that there is no escrow', async () => {
    const wrapper = await mount({ kind: 'widget', title: 'BTC chart', widgetCount: 1, versionCount: 3, chatCount: 2, savedWallet: wallet })
    click('20')
    await settle(wrapper)
    click('Review')
    await settle(wrapper)
    const text = bodyText()
    expect(text).toContain('Only the active version’s code travels.')
    expect(text).toMatch(/Buyers pay 20(\.00)? USDC straight to your wallet \(EPjF/)
    expect(text).toContain('no escrow')
    expect(text).not.toContain('community feed')
  })

  it('credits the creator of the work it remakes', async () => {
    const wrapper = await mount({ origin: origin({ authorId: 'u2', authorUsername: 'bob', originAuthorUsername: 'carol' }), originIsMine: false })
    click('Review')
    await settle(wrapper)
    expect(bodyText()).toContain('credited as a remake of @carol’s work')
  })
})
