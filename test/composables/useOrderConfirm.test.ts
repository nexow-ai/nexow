// @vitest-environment nuxt
//
// The promise-based consent queue behind the #6 order gate: requestOrderConfirm()
// resolves true/false when the host modal resolves the head of the queue, and
// multiple pending requests are served FIFO.

import { describe, it, expect, beforeEach } from 'vitest'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'

describe('useOrderConfirm', () => {
  const c = useOrderConfirm()

  beforeEach(() => {
    while (c.hasPending.value) c.resolveCurrent(false)
  })

  it('resolves true when the current request is confirmed', async () => {
    const p = c.requestOrderConfirm({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', units: 100 })
    expect(c.hasPending.value).toBe(true)
    expect(c.current.value).toMatchObject({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD' })
    c.resolveCurrent(true)
    await expect(p).resolves.toBe(true)
    expect(c.hasPending.value).toBe(false)
  })

  it('resolves false when declined', async () => {
    const p = c.requestOrderConfirm({ kind: 'closePosition', venue: 'oanda', symbol: 'EUR_USD' })
    c.resolveCurrent(false)
    await expect(p).resolves.toBe(false)
  })

  it('serves multiple pending requests FIFO', async () => {
    const p1 = c.requestOrderConfirm({ kind: 'order', venue: 'a', symbol: 'X' })
    const p2 = c.requestOrderConfirm({ kind: 'order', venue: 'b', symbol: 'Y' })
    // The first request is shown first.
    expect(c.current.value).toMatchObject({ venue: 'a' })
    c.resolveCurrent(true)
    await expect(p1).resolves.toBe(true)
    // Then the second advances to the head.
    expect(c.current.value).toMatchObject({ venue: 'b' })
    c.resolveCurrent(false)
    await expect(p2).resolves.toBe(false)
  })
})
