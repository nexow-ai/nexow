// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { parseBridgeMessage } from '~/widgets/bridgeMessages'

describe('parseBridgeMessage', () => {
  it('accepts a known inbound message', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'log', level: 'warn', message: 'x' }))
      .toMatchObject({ type: 'log', level: 'warn' })
  })

  it('accepts an eval:result from the Terminal', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'eval:result', reqId: 1, ok: true, kind: 'number', value: '2' }))
      .toMatchObject({ type: 'eval:result', reqId: 1 })
  })

  it('accepts the boot:done a sandbox sends when its widget has rendered', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'boot:done' }))
      .toMatchObject({ type: 'boot:done' })
  })

  it('accepts a perf:result metrics snapshot', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'perf:result', reqId: 3, sample: { winMs: 1000 } }))
      .toMatchObject({ type: 'perf:result', reqId: 3 })
  })

  // The APP surface (sandbox-v37): five iframe->host types the parser must admit…
  it.each([
    { __nexow: true, type: 'backend:call', reqId: 1, name: 'quote', input: { symbol: 'BTC' } },
    { __nexow: true, type: 'app:request', reqId: 2, method: 'me', params: {} },
    { __nexow: true, type: 'db:query', reqId: 3, collection: 'orders', q: { where: { status: 'open' } } },
    { __nexow: true, type: 'realtime:subscribe', channel: 'ticks' },
    { __nexow: true, type: 'realtime:unsubscribe', channel: 'ticks' },
    // sandbox-v38: member realtime
    { __nexow: true, type: 'realtime:publish', reqId: 4, channel: 'room', event: 'move', payload: { x: 1 } },
    { __nexow: true, type: 'realtime:presence', channel: 'room' },
    { __nexow: true, type: 'realtime:unpresence', channel: 'room' }
  ])('accepts the app message $type', (msg) => {
    expect(parseBridgeMessage(msg)).toMatchObject({ type: msg.type })
  })

  // …and the replies, which only ever travel host->iframe. A widget forging one
  // of these up the bridge must be refused at the seam, not dispatched.
  it.each(['backend:response', 'app:response', 'db:response', 'realtime:event', 'realtime:response', 'realtime:roster'])(
    'rejects %s, which only ever travels host to iframe',
    (type) => {
      expect(parseBridgeMessage({ __nexow: true, type, reqId: 1, ok: true, result: null })).toBeNull()
    }
  )

  it('rejects eval:request, which only ever travels host to iframe', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'eval:request', reqId: 1, source: '1+1' })).toBeNull()
  })

  it('rejects perf:request, which only ever travels host to iframe', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'perf:request', reqId: 1 })).toBeNull()
  })

  it('rejects an unknown type', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'eval:whatever' })).toBeNull()
  })

  it('rejects anything without the marker', () => {
    expect(parseBridgeMessage({ type: 'eval:result', reqId: 1 })).toBeNull()
    expect(parseBridgeMessage(null)).toBeNull()
    expect(parseBridgeMessage('eval:result')).toBeNull()
  })
})
