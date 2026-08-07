// Buy AI credits — the one-time top-up sheet. Everything here is a price quote,
// so the failure modes are commercial rather than cosmetic:
//
//   • the credits on a tile must be derived at THIS DEPLOYMENT'S margin, because
//     checkout charges at that margin; a tile rendered at the library default
//     advertises a grant the invoice will not honour;
//   • the "Best value" / "% off" badges must follow the pack table, not a
//     hand-placed class — a discount badge on the wrong tile is a false claim;
//   • a pack must not be clickable twice while its checkout is redirecting;
//   • and when checkout can't start, the user has to be told — silently doing
//     nothing on a payment button is the worst outcome on this screen.
//
// The modal body is TELEPORTED to document.body by UModal, so assertions query
// the document, not the wrapper.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BuyCreditsModal from '~/components/account/BuyCreditsModal.vue'
import { CREDIT_PACKS, packCredits } from '~/billing/plans'
import { DEFAULT_CREDIT_MARGIN_PCT } from '~/billing/pricing'
import { clearNotifyThrottle, registerNotifySink, type AppNotice } from '~/utils/notify'

// A deploy-specific margin, deliberately NOT the library default, so a tile that
// quietly fell back to the default is a visible failure.
const MARGIN = 900

const notices: AppNotice[] = []

// notify() throttles identical titles for 8s and every failure here carries the
// same one ("Buy AI credits"), so nudge the clock forward per case — otherwise a
// second notice is swallowed by a throttle that has nothing to do with this
// component.
const realNow = Date.now.bind(Date)
let clockShift = 0
vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockShift)

/** Where the pack tile tried to send the browser. */
let navigatedTo: string | null = null
const originalHref = Object.getOwnPropertyDescriptor(window.location, 'href')

const state = {
  url: null as string | null,
  error: null as (Error & { statusCode?: number }) | null,
  /** Resolve manually to hold checkout in flight (the busy/disabled case). */
  hold: null as { resolve: () => void } | null
}

/** Params declared so `mock.calls[n][1]` stays indexable under typecheck. */
const fetchMock = vi.fn(async (url: string, _opts?: { method?: string, body?: unknown }): Promise<unknown> => {
  expect(url).toBe('/api/billing/checkout-credits')
  if (state.hold) await new Promise<void>((resolve) => { state.hold = { resolve } })
  if (state.error) throw state.error
  return { url: state.url }
})

function statusError(statusCode: number): Error & { statusCode?: number } {
  return Object.assign(new Error(`HTTP ${statusCode}`), { statusCode })
}

const packTiles = (): HTMLButtonElement[] =>
  [...document.querySelectorAll('button.pack')] as HTMLButtonElement[]
const bodyText = (): string => document.body.textContent ?? ''

let wrapper: VueWrapper | null = null

/** Mount closed, then open — the app drives it the same way (v-model from the tab). */
async function openModal(): Promise<VueWrapper> {
  wrapper = (await mountSuspended(BuyCreditsModal, { props: { open: false } })) as VueWrapper
  expect(packTiles()).toHaveLength(0)
  await wrapper.setProps({ open: true })
  await vi.waitFor(() => {
    if (!packTiles().length) throw new Error('modal body not teleported yet')
  })
  return wrapper
}

beforeEach(() => {
  clockShift += 60_000
  const config = useRuntimeConfig().public as unknown as Record<string, unknown>
  config.creditMarginPct = MARGIN
  vi.stubGlobal('$fetch', fetchMock)
  fetchMock.mockClear()
  notices.length = 0
  clearNotifyThrottle()
  // Re-bind after the notify plugin may have stolen the sink at Nuxt boot.
  registerNotifySink((notice) => { notices.push(notice) })
  navigatedTo = null
  state.url = null
  state.error = null
  state.hold = null
  Object.defineProperty(window.location, 'href', {
    configurable: true,
    get: () => 'http://localhost:3000/',
    set: (value: string) => { navigatedTo = value }
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  delete (useRuntimeConfig().public as unknown as Record<string, unknown>).creditMarginPct
  if (originalHref) Object.defineProperty(window.location, 'href', originalHref)
  else delete (window.location as unknown as Record<string, unknown>).href
})

describe('AccountBuyCreditsModal — the catalogue', () => {
  it('renders one tile per pack, priced and quoted at the deployment margin', async () => {
    await openModal()
    const tiles = packTiles()
    expect(tiles).toHaveLength(CREDIT_PACKS.length)

    CREDIT_PACKS.forEach((pack, i) => {
      const atMargin = packCredits(pack, MARGIN)
      const atDefault = packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)
      // The margins must actually differ, or this assertion proves nothing.
      expect(atMargin).not.toBe(atDefault)

      const text = tiles[i]!.textContent ?? ''
      expect(text).toContain(atMargin.toLocaleString('en'))
      expect(text).not.toContain(atDefault.toLocaleString('en'))
      // …and the price it will actually charge.
      expect(text).toContain((pack.priceCents / 100).toLocaleString('en', { style: 'currency', currency: 'USD' }))
      // …plus the per-1K rate that makes the tiers comparable.
      expect(text).toContain('/ 1K')
    })

    expect(bodyText()).toContain('Buy AI credits')
    expect(bodyText()).toContain('One-time top-up')
    expect(bodyText()).toContain("You'll be redirected to Stripe")
  })

  it('badges exactly the featured pack "Best value" and the rest by their real discount', async () => {
    await openModal()
    const tiles = packTiles()
    const featured = CREDIT_PACKS.filter((p) => p.featured)
    expect(featured).toHaveLength(1)

    expect(document.querySelectorAll('.best-badge')).toHaveLength(1)
    const featuredTile = tiles[CREDIT_PACKS.findIndex((p) => p.featured)]!
    expect(featuredTile.querySelector('.best-badge')?.textContent).toContain('Best value')
    expect(featuredTile.classList.contains('pack--featured')).toBe(true)
    // The featured pack advertises "Best value" INSTEAD of a percentage.
    expect(featuredTile.querySelector('.off-badge')).toBeNull()

    // The entry pack carries no volume bonus, so it must claim no discount.
    const entryIndex = CREDIT_PACKS.findIndex((p) => p.volumeBonus === 0)
    expect(tiles[entryIndex]!.querySelector('.off-badge')).toBeNull()
    expect(tiles[entryIndex]!.querySelector('.best-badge')).toBeNull()

    // …and the discounted, non-featured tiers state a rounded percentage.
    const topTier = CREDIT_PACKS.length - 1
    expect(tiles[topTier]!.querySelector('.off-badge')?.textContent).toContain('17% off')
  })
})

describe('AccountBuyCreditsModal — buying', () => {
  it('starts checkout for the pack that was clicked and hands the browser to Stripe', async () => {
    state.url = 'https://checkout.stripe.test/session/abc'
    await openModal()

    await packTiles()[1]!.click()
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, opts] = fetchMock.mock.calls[0]!
    expect(opts?.method).toBe('POST')
    expect(opts?.body).toEqual({ packId: CREDIT_PACKS[1]!.id })
    expect(navigatedTo).toBe('https://checkout.stripe.test/session/abc')
    expect(notices).toHaveLength(0)
  })

  it('locks every tile while a checkout is in flight, so one click is one payment', async () => {
    state.hold = { resolve: () => {} }
    state.url = 'https://checkout.stripe.test/session/abc'
    await openModal()

    await packTiles()[0]!.click()
    await flushPromises()

    for (const tile of packTiles()) expect(tile.disabled).toBe(true)
    // A second click on a locked list must not open a second checkout.
    await packTiles()[2]!.click()
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    state.hold.resolve()
    await flushPromises()
    for (const tile of packTiles()) expect(tile.disabled).toBe(false)
  })

  it('says so, gently, when billing is not configured on this deploy', async () => {
    state.error = statusError(503)
    await openModal()

    await packTiles()[0]!.click()
    await flushPromises()

    expect(navigatedTo).toBeNull()
    expect(notices).toHaveLength(1)
    // Not the user's fault and not an outage they can act on → info, not error.
    expect(notices[0]!.level).toBe('info')
    expect(notices[0]!.title).toBe('Buy AI credits')
    expect(notices[0]!.description).toContain('Could not start checkout')
    // And the list unlocks so they can retry.
    for (const tile of packTiles()) expect(tile.disabled).toBe(false)
  })

  it('reports a real failure as an error, including a checkout that returned no URL', async () => {
    state.error = statusError(500)
    await openModal()
    await packTiles()[0]!.click()
    await flushPromises()
    expect(notices.at(-1)!.level).toBe('error')

    // A 200 with `url: null` is the silent version of the same failure — it must
    // not leave the user staring at a tile that did nothing.
    clockShift += 60_000
    state.error = null
    state.url = null
    await packTiles()[0]!.click()
    await flushPromises()
    expect(navigatedTo).toBeNull()
    expect(notices.at(-1)!.level).toBe('error')
    expect(notices).toHaveLength(2)
  })
})

describe('AccountBuyCreditsModal — dismissal', () => {
  it('tells its parent when the sheet is dismissed', async () => {
    const w = await openModal()
    const close = document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
    expect(close).toBeTruthy()
    close!.click()
    await flushPromises()
    expect(w.emitted('update:open')).toEqual([[false]])
  })
})
