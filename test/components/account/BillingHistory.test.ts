// Account → Plans → Billing: the receipt list. This is the screen a user opens
// when they are unsure whether they were charged, so the failures that matter are
// the quiet ones — a row that hides the amount, a "+0" credit chip on a refund, a
// dead "Invoice" link on a transaction Stripe never issued one for, or an empty
// list that never says it is empty because the fetch died.
//
// The route is RLS-scoped and has its own suite; here $fetch is stubbed so each
// shape of the response can be put in front of the component directly.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BillingHistory from '~/components/account/BillingHistory.vue'

interface Transaction {
  id: string
  kind: 'subscription' | 'purchase' | 'refund' | 'adjustment'
  status: string
  amount_cents: number
  currency: string
  credits: number
  description: string | null
  plan_key: string | null
  invoice_url: string | null
  created_at: string
}

function tx(over: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    kind: 'purchase',
    status: 'paid',
    amount_cents: 4999,
    currency: 'usd',
    credits: 280000,
    description: 'Power Chest',
    plan_key: null,
    invoice_url: 'https://stripe.test/receipt/1',
    created_at: '2026-07-14T12:00:00.000Z',
    ...over
  }
}

const state = {
  transactions: [] as Transaction[] | undefined,
  error: null as Error | null
}

/** Params declared so `mock.calls[n][0]` stays indexable under typecheck. */
const fetchMock = vi.fn(async (url: string, _opts?: Record<string, unknown>): Promise<unknown> => {
  if (state.error) throw state.error
  expect(url).toBe('/api/billing/transactions')
  return { transactions: state.transactions }
})

/** Mount and let the onMounted fetch settle before asserting. */
async function mount(): Promise<VueWrapper> {
  const wrapper = (await mountSuspended(BillingHistory)) as VueWrapper
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('$fetch', fetchMock)
  fetchMock.mockClear()
  state.transactions = []
  state.error = null
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AccountBillingHistory — nothing to show', () => {
  it('says the list is empty rather than showing a bare panel', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('No payments yet')
    expect(wrapper.findAll('.tx')).toHaveLength(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('still resolves to the empty state when the route fails (signed out / billing off)', async () => {
    state.error = new Error('401')
    const wrapper = await mount()
    // The panel must settle, not sit blank forever on a swallowed error.
    expect(wrapper.text()).toContain('No payments yet')
    expect(wrapper.findAll('.tx')).toHaveLength(0)
  })

  it('survives a response with no transactions key at all', async () => {
    state.transactions = undefined
    const wrapper = await mount()
    expect(wrapper.text()).toContain('No payments yet')
  })
})

describe('AccountBillingHistory — the rows', () => {
  it('renders one row per transaction with amount, kind and date', async () => {
    state.transactions = [
      tx({ id: 'a', kind: 'purchase', description: 'Power Chest', amount_cents: 4999 }),
      tx({ id: 'b', kind: 'subscription', description: null, amount_cents: 999, credits: 50000 })
    ]
    const wrapper = await mount()
    const rows = wrapper.findAll('.tx')
    expect(rows).toHaveLength(2)

    const first = rows[0]!.text()
    expect(first).toContain('Power Chest')
    expect(first).toContain('Credit purchase') // the kind label, under the description
    expect(first).toContain('$49.99')
    expect(first).toContain('2026')

    // No description → the kind label is promoted to the title, so the row is
    // never blank.
    expect(rows[1]!.text()).toContain('Subscription')
    expect(rows[1]!.text()).toContain('$9.99')

    // The empty-state line must be gone once there is anything to show.
    expect(wrapper.text()).not.toContain('No payments yet')
  })

  it('labels every transaction kind in English', async () => {
    state.transactions = [
      tx({ id: 'a', kind: 'subscription', description: null }),
      tx({ id: 'b', kind: 'purchase', description: null }),
      tx({ id: 'c', kind: 'refund', description: null }),
      tx({ id: 'd', kind: 'adjustment', description: null })
    ]
    const wrapper = await mount()
    const text = wrapper.text()
    for (const label of ['Subscription', 'Credit purchase', 'Refund', 'Adjustment']) {
      expect(text).toContain(label)
    }
    expect(text).not.toContain('account.billing.kind')
  })

  it('shows the granted credits only when credits were actually granted', async () => {
    state.transactions = [
      tx({ id: 'a', credits: 280000 }),
      tx({ id: 'b', kind: 'refund', credits: 0, amount_cents: -4999 })
    ]
    const wrapper = await mount()
    const chips = wrapper.findAll('.credits-chip')
    expect(chips).toHaveLength(1)
    // Grouped for readability, and signed so it reads as a grant.
    expect(chips[0]!.text()).toBe('+280,000')
    // A refund must not advertise "+0" credits.
    expect(wrapper.findAll('.tx')[1]!.find('.credits-chip').exists()).toBe(false)
    expect(wrapper.findAll('.tx')[1]!.text()).toContain('-$49.99')
  })

  it('links to Stripe only for transactions that have a receipt', async () => {
    state.transactions = [
      tx({ id: 'a', invoice_url: 'https://stripe.test/receipt/1' }),
      tx({ id: 'b', invoice_url: null })
    ]
    const wrapper = await mount()
    const links = wrapper.findAll('a')
    expect(links).toHaveLength(1)
    expect(links[0]!.attributes('href')).toBe('https://stripe.test/receipt/1')
    expect(links[0]!.text()).toContain('Invoice')
    // Opening a payment processor in-place would lose the panel state; and the
    // outbound link must not hand Stripe a window opener.
    expect(links[0]!.attributes('target')).toBe('_blank')
    expect(links[0]!.attributes('rel')).toBe('noopener')
  })

  it('formats each amount in the currency it was charged in', async () => {
    state.transactions = [
      tx({ id: 'a', amount_cents: 999, currency: 'usd' }),
      tx({ id: 'b', amount_cents: 1699, currency: 'eur' }),
      // A row written before the currency column existed must not crash the list.
      tx({ id: 'c', amount_cents: 500, currency: '' })
    ]
    const wrapper = await mount()
    const rows = wrapper.findAll('.tx')
    expect(rows[0]!.text()).toContain('$9.99')
    expect(rows[1]!.text()).toContain('16.99')
    expect(rows[1]!.text()).toContain('€')
    expect(rows[2]!.text()).toContain('$5.00')
  })

  it('gives each kind its own icon so the list scans without reading', async () => {
    state.transactions = [
      tx({ id: 'a', kind: 'subscription' }),
      tx({ id: 'b', kind: 'purchase' }),
      tx({ id: 'c', kind: 'refund' }),
      tx({ id: 'd', kind: 'adjustment' })
    ]
    const wrapper = await mount()
    const names = wrapper.findAll('.tx-ico span').map((s) => s.attributes('name'))
    expect(names).toEqual([
      'i-lucide-refresh-cw',
      'i-lucide-coins',
      'i-lucide-undo-2',
      'i-lucide-sliders-horizontal'
    ])
  })
})
