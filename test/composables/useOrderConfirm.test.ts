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

  it('invalidates spoken approval while editing and gives a revision its own fresh consent', async () => {
    const signal = new AbortController()
    const original = c.requestOrderDecision({kind:'copilotAction',title:'Send to Alice',origin:'copilot',voiceConfirmable:true,editable:{text:'Today',recipient:'@alice'}},{signal:signal.signal})
    const oldId = c.current.value!.id
    c.editCurrent()
    expect(c.voicePending.value).toBeNull()
    c.reviseCurrent({text:'Tomorrow',recipient:'@alina'})
    await expect(original).resolves.toEqual({text:'Tomorrow',recipient:'@alina'})
    const revised=c.requestOrderDecision({kind:'copilotAction',title:'Send to Alina',origin:'copilot',voiceConfirmable:true,editable:{text:'Tomorrow',recipient:'@alina'}},{signal:signal.signal})
    c.settle(oldId,true)
    expect(c.hasPending.value).toBe(true)
    signal.abort()
    await expect(revised).resolves.toBe(false)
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

  describe('withdrawal (abort signal)', () => {
    // A Stop, or a Copilot run that ended, must take its dialog down: a request
    // left on screen could still be approved by a later click or a spoken "yes".
    it('withdraws a queued request when its signal aborts', async () => {
      const ac = new AbortController()
      const p = c.requestOrderConfirm({ kind: 'copilotAction', title: 'Send a message to Alice' }, { signal: ac.signal })
      expect(c.current.value).toMatchObject({ kind: 'copilotAction' })
      ac.abort()
      await expect(p).resolves.toBe(false)
      expect(c.hasPending.value).toBe(false)
    })

    it('never queues a request whose signal is already aborted', async () => {
      const ac = new AbortController()
      ac.abort()
      const p = c.requestOrderConfirm({ kind: 'copilotAction', title: 'Post' }, { signal: ac.signal })
      expect(c.hasPending.value).toBe(false)
      await expect(p).resolves.toBe(false)
    })

    it('withdrawing one request leaves its neighbours queued', async () => {
      const ac = new AbortController()
      const first = c.requestOrderConfirm({ kind: 'walletAddress', widgetTitle: 'Tip Jar' })
      const second = c.requestOrderConfirm({ kind: 'copilotAction', title: 'Close screen' }, { signal: ac.signal })
      ac.abort()
      await expect(second).resolves.toBe(false)
      expect(c.current.value).toMatchObject({ kind: 'walletAddress' })
      c.resolveCurrent(true)
      await expect(first).resolves.toBe(true)
    })

    it('an abort after the answer changes nothing', async () => {
      const ac = new AbortController()
      const p = c.requestOrderConfirm({ kind: 'copilotAction', title: 'Post' }, { signal: ac.signal })
      c.resolveCurrent(true)
      await expect(p).resolves.toBe(true)
      ac.abort()
      expect(c.hasPending.value).toBe(false)
    })

    it('withdraws while a host is mounted too', async () => {
      const release = c.registerConfirmHost()
      try {
        const ac = new AbortController()
        const p = c.requestOrderConfirm({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD' }, { signal: ac.signal })
        expect(c.hasPending.value).toBe(true)
        ac.abort()
        await expect(p).resolves.toBe(false)
        expect(c.hasPending.value).toBe(false)
      } finally {
        release()
      }
    })
  })

  describe('answering by id (the voice layer)', () => {
    it('settle answers exactly the named request, not the head', async () => {
      const head = c.requestOrderConfirm({ kind: 'walletAddress', widgetTitle: 'Tip Jar' })
      const action = c.requestOrderConfirm({ kind: 'copilotAction', title: 'Send', origin: 'copilot', voiceConfirmable: true })
      const target = c.voicePending.value!
      expect(target).toMatchObject({ kind: 'copilotAction' })
      let headSettled = false
      void head.then(() => { headSettled = true })
      c.settle(target.id, true)
      await expect(action).resolves.toBe(true)
      await Promise.resolve()
      expect(headSettled).toBe(false)
      expect(c.current.value).toMatchObject({ kind: 'walletAddress' })
      c.resolveCurrent(false)
      await expect(head).resolves.toBe(false)
    })

    it('settling a request that is gone is a no-op', async () => {
      const p = c.requestOrderConfirm({ kind: 'copilotAction', title: 'Send', voiceConfirmable: true })
      const id = c.voicePending.value!.id
      c.resolveCurrent(false)
      await expect(p).resolves.toBe(false)
      const next = c.requestOrderConfirm({ kind: 'order', venue: 'a', symbol: 'X' })
      c.settle(id, true)
      expect(c.current.value).toMatchObject({ venue: 'a' })
      c.resolveCurrent(false)
      await expect(next).resolves.toBe(false)
    })

    // Widget code is untrusted: its requests stay click-only even when one sits at
    // the head of the queue and a voice-confirmable request waits behind it.
    it('voicePending skips requests that are not voice-confirmable', async () => {
      const widget = c.requestOrderConfirm({ kind: 'walletTransfer', widgetTitle: 'Tip Jar', to: 'x', amountUsdc: 1 })
      expect(c.voicePending.value).toBeNull()
      const trade = c.requestOrderConfirm({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', origin: 'copilot', voiceConfirmable: true })
      expect(c.voicePending.value).toMatchObject({ kind: 'order', origin: 'copilot' })
      c.resolveCurrent(false)
      c.resolveCurrent(false)
      await expect(widget).resolves.toBe(false)
      await expect(trade).resolves.toBe(false)
      expect(c.voicePending.value).toBeNull()
    })

    it('exposes one shared voiceListening flag', () => {
      const other = useOrderConfirm()
      c.voiceListening.value = true
      expect(other.voiceListening.value).toBe(true)
      c.voiceListening.value = false
    })
  })
})
