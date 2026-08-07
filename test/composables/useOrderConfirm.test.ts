// @vitest-environment nuxt
//
// The promise-based consent queue behind the #6 order gate — and, since Public
// widgets, behind every other consequential ask untrusted widget code can make
// (roomJoin / walletAddress / walletTransfer): requestOrderConfirm() resolves
// true/false when the host modal resolves the head of the queue, and multiple
// pending requests are served FIFO regardless of kind. Each caller must get ITS
// OWN answer — resolving one request must never settle another, or a widget
// could ride a neighbouring consent.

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

  describe('public-widget request kinds', () => {
    it('serves a roomJoin and a walletTransfer FIFO, resolving each promise independently', async () => {
      const join = c.requestOrderConfirm({
        kind: 'roomJoin',
        widgetTitle: 'Momentum Radar',
        audience: 'friends',
        ownerName: 'ada'
      })
      const transfer = c.requestOrderConfirm({
        kind: 'walletTransfer',
        widgetTitle: 'Tip Jar',
        to: 'Fh3kSoLbAsE58AddR',
        amountUsdc: 1.5,
        reason: 'Monthly supporter tip'
      })

      // The join heads the queue; answering it must not settle the transfer too.
      let transferSettled = false
      void transfer.then(() => { transferSettled = true })
      expect(c.current.value).toMatchObject({ kind: 'roomJoin', widgetTitle: 'Momentum Radar' })
      c.resolveCurrent(true)
      await expect(join).resolves.toBe(true)
      expect(transferSettled).toBe(false)

      // The transfer then advances to the head and gets its own, different answer.
      expect(c.current.value).toMatchObject({ kind: 'walletTransfer', amountUsdc: 1.5 })
      c.resolveCurrent(false)
      await expect(transfer).resolves.toBe(false)
      expect(c.hasPending.value).toBe(false)
    })

    it('resolveCurrent answers exactly the pending head, whatever its kind', async () => {
      const address = c.requestOrderConfirm({ kind: 'walletAddress', widgetTitle: 'Tip Jar' })
      const join = c.requestOrderConfirm({
        kind: 'roomJoin',
        widgetTitle: 'Momentum Radar',
        audience: null,
        ownerName: null
      })

      // Declining the head declines the address request, not the join behind it.
      c.resolveCurrent(false)
      await expect(address).resolves.toBe(false)
      expect(c.current.value).toMatchObject({ kind: 'roomJoin' })

      c.resolveCurrent(true)
      await expect(join).resolves.toBe(true)
    })
  })
})
