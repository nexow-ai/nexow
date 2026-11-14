// A SCREEN OR WORKSPACE ANNOUNCED IN THE FEED, FREE AND PAID.
//
// Layouts are the kind where the paywall is easiest to get wrong, because the thing on
// screen is genuinely safe to show: a wireframe is boxes and titles, it carries no
// code, and it is exactly what someone is being asked to buy. So the wireframe STAYS
// on a locked card — hiding it would be hiding the pitch — and what changes is the
// action. Save / Fork open the purchase gate, and the price stops being something
// you discover by clicking.
//
// The stamps that make that decision (`locked`, `priceUsdc`, `rootId`) ride the post's
// artifact, written there by the publish RPC. They have to survive parseAssetPreview,
// which is the specific thing that used to drop them for these two kinds — a parser
// that loses `locked` gives every paid layout an Add button, and the refusal then
// arrives as an error instead of as a price.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AssetPostAttachment from '~/components/marketplace/AssetPostAttachment.vue'

const stubs = {
  MarketplaceLayoutPreview: true,
  MarketplaceAssetHistory: true,
  MarketplaceCheckoutModal: true,
  MarketplacePurchaseGateModal: true
}

const boxes = [{ title: 'Book', fx: 0, fy: 0, fw: 0.5, fh: 0.5 }]

function screen(over: Record<string, unknown> = {}) {
  return {
    title: 'Order flow',
    widgetCount: 4,
    groupCount: 0,
    linkCount: 0,
    boxes,
    assetId: 'asset-1',
    rootId: 'root-1',
    ...over
  }
}

const mount = (artifact: Record<string, unknown>, kind: 'screen' | 'workspace' = 'screen') =>
  mountSuspended(AssetPostAttachment, {
    props: { kind, artifact, seller: 'Ada' },
    global: { stubs }
  })

describe('MarketplaceAssetPostAttachment', () => {
  it('offers both Save / Fork targets on a free layout', async () => {
    const wrapper = await mount(screen())

    expect(wrapper.find('button[aria-label="Fork screen"]').exists()).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().trim() === 'Save')).toBe(true)
    expect(wrapper.text()).not.toContain('USDC')
    expect(wrapper.find('marketplace-checkout-modal-stub').exists()).toBe(false)
    expect(wrapper.find('marketplace-purchase-gate-modal-stub').exists()).toBe(false)
  })

  it('keeps Save / Fork on a priced unpaid layout — gate + checkout are mounted', async () => {
    const wrapper = await mount(screen({ locked: true, priceUsdc: 25 }))

    expect(wrapper.find('button[aria-label="Fork screen"]').exists()).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().trim() === 'Save')).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().includes('Buy'))).toBe(false)
    expect(wrapper.text()).toContain('25 USDC')
    expect(wrapper.find('marketplace-purchase-gate-modal-stub').exists()).toBe(true)
    expect(wrapper.find('marketplace-checkout-modal-stub').exists()).toBe(true)
  })

  // The wireframe is the pitch, not the product.
  it('keeps showing the layout while it is locked — a wireframe gives nothing away', async () => {
    const wrapper = await mount(screen({ locked: true, priceUsdc: 25 }))

    expect(wrapper.find('marketplace-layout-preview-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain('Order flow')
    expect(wrapper.text()).toContain('4 widgets')
  })

  // The listing carries its publisher's picture (0213): shown instead of the wireframe.
  it('shows the picture a screen listing carries, else its wireframe', async () => {
    const PIC = 'data:image/jpeg;base64,c2hvdA=='
    const pictured = await mount(screen({ thumbnail: PIC }))
    expect(pictured.find('[data-testid="listing-picture"] img:last-child').attributes('src')).toBe(PIC)
    expect(pictured.find('marketplace-layout-preview-stub').exists()).toBe(false)

    const workspace = await mount({ kind: 'workspace', title: 'Desk', screens: [{ title: 'A', boxes }], thumbnail: PIC }, 'workspace')
    expect(workspace.find('[data-testid="listing-picture"]').exists()).toBe(true)
    expect(workspace.find('marketplace-layout-preview-stub').exists()).toBe(false)
  })

  it('gives a buyer who owns it the ordinary actions, and still names the price paid', async () => {
    const wrapper = await mount(screen({ priceUsdc: 25 }))

    expect(wrapper.find('button[aria-label="Fork screen"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Owned')
  })

  it('does the same for a workspace, whose fork button names the right thing', async () => {
    const locked = await mount(
      {
        title: 'Trading floor',
        screenCount: 2,
        screens: [screen(), screen({ title: 'News' })],
        assetId: 'asset-2',
        rootId: 'root-2',
        locked: true,
        priceUsdc: 40
      },
      'workspace'
    )

    expect(locked.find('button[aria-label="Fork workspace"]').exists()).toBe(true)
    expect(locked.findAll('button').some((b) => b.text().includes('Buy'))).toBe(false)
    expect(locked.text()).toContain('2 screens')

    const free = await mount(
      { title: 'Trading floor', screenCount: 1, screens: [screen()], assetId: 'asset-3' },
      'workspace'
    )
    expect(free.find('button[aria-label="Fork workspace"]').exists()).toBe(true)
  })

  // A text post that happens to be typed 'screen', a legacy row, a null column: the
  // attachment stays out of the way rather than drawing an empty frame with buttons.
  it('renders nothing when the post carries no artifact', async () => {
    const wrapper = await mountSuspended(AssetPostAttachment, {
      props: { kind: 'screen', artifact: null },
      global: { stubs }
    })
    expect(wrapper.find('button').exists()).toBe(false)
  })
})
