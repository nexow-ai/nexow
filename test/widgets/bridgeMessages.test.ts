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

  it('rejects eval:request, which only ever travels host to iframe', () => {
    expect(parseBridgeMessage({ __nexow: true, type: 'eval:request', reqId: 1, source: '1+1' })).toBeNull()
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
