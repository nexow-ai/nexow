// The recovery path for money that moved but never landed.
//
// The receipt machinery was already right — a signature is written to disk before
// the first verification attempt, and reopening the listing re-quotes the same order
// and settles it — but nothing SURFACED it, so recovering a stranded payment meant
// knowing to navigate back to the exact listing. That is not a plan a buyer has.
//
// Mobile is what made it urgent: a deep-link payment leaves the browser for the
// Phantom app and returns on a cold load, so anything that interrupts the trip leaves
// a paid order with no thread back to it.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PendingPayments from '~/components/marketplace/PendingPayments.vue'

const RECEIPTS_KEY = 'nexow-marketplace-receipts'

const SIGNATURE = '5xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU9pQr4Nd1mQe2s8kLp9ZbXcVu'

function strand(over: Record<string, unknown> = {}) {
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify([{
    orderId: 'order-1',
    assetId: 'asset-1',
    signature: SIGNATURE,
    title: 'BTC desk',
    at: Date.now(),
    ...over
  }]))
}

beforeEach(() => {
  localStorage.removeItem(RECEIPTS_KEY)
  useState<string | null>('nexow-market-item').value = null
})

afterEach(() => {
  localStorage.removeItem(RECEIPTS_KEY)
})

describe('MarketplacePendingPayments', () => {
  it('stays out of the way when nothing is owed', async () => {
    const wrapper = await mountSuspended(PendingPayments)
    expect(wrapper.text().trim()).toBe('')
  })

  // The two facts that matter to somebody who has already paid: which thing, and
  // that paying again is not what finishing means.
  it('names the unfinished purchase and promises no second charge', async () => {
    strand()
    const wrapper = await mountSuspended(PendingPayments)

    expect(wrapper.text()).toContain('BTC desk')
    expect(wrapper.text()).toContain('won’t be charged twice')
    expect(wrapper.text()).toContain('Finish purchase')
  })

  // One tap has to land on the listing, because that is the surface that re-quotes
  // the order, finds the receipt and settles it.
  it('reopens the listing the payment belongs to', async () => {
    strand()
    const wrapper = await mountSuspended(PendingPayments)

    await wrapper.find('button').trigger('click')
    expect(useState<string | null>('nexow-market-item').value).toBe('asset-1')
  })

  // A signature stays valid on chain forever, but an offer to finish a purchase from
  // last quarter is noise, not help.
  it('forgets a receipt too old to still be worth resuming', async () => {
    strand({ at: Date.now() - 60 * 24 * 60 * 60 * 1000 })
    const wrapper = await mountSuspended(PendingPayments)
    expect(wrapper.text().trim()).toBe('')
  })

  it('survives storage holding something that isn’t a receipt', async () => {
    localStorage.setItem(RECEIPTS_KEY, '{"not":"an array"}')
    const wrapper = await mountSuspended(PendingPayments)
    expect(wrapper.text().trim()).toBe('')
  })
})
