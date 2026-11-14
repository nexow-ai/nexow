// @vitest-environment node
//
// A spectator's sandbox runs someone else's widget (0212). It may read public market data and
// use the harmless chrome messages; everything that reaches the viewer's own connections,
// keys, wallet, storage or backends is refused — a request with an error answer (so the
// widget's promise settles), a fire-and-forget message by dropping it.

import { describe, expect, it } from 'vitest'
import { SPECTATOR_REFUSAL, spectatorVerdict } from '~/widgets/bridge/spectatorGate'

describe('spectatorVerdict', () => {
  it('lets public market reads through', () => {
    for (const method of ['history', 'feed', 'optionsChain']) {
      expect(spectatorVerdict({ type: 'data:request', reqId: 1, method })).toEqual({ allow: true })
    }
  })

  it('refuses the viewer\'s accounts, orders, queries and scraping, with an answer', () => {
    for (const method of ['account', 'positions', 'order', 'closePosition', 'query', 'sheet', 'scrape']) {
      expect(spectatorVerdict({ type: 'data:request', reqId: 7, method })).toEqual({
        allow: false,
        reply: { type: 'data:response', reqId: 7, error: SPECTATOR_REFUSAL }
      })
    }
  })

  it('refuses wallet, storage, files, APIs and backends, each with its own answer type', () => {
    expect(spectatorVerdict({ type: 'wallet:request', reqId: 2, method: 'sign' })).toMatchObject({ allow: false, reply: { type: 'wallet:response', reqId: 2 } })
    expect(spectatorVerdict({ type: 'store:request', reqId: 3, method: 'put' })).toMatchObject({ allow: false, reply: { type: 'store:response' } })
    expect(spectatorVerdict({ type: 'files:request', reqId: 4, method: 'list' })).toMatchObject({ allow: false, reply: { type: 'files:response' } })
    expect(spectatorVerdict({ type: 'api:request', reqId: 5, method: 'get' })).toMatchObject({ allow: false, reply: { type: 'api:response' } })
    expect(spectatorVerdict({ type: 'backend:call', reqId: 6 })).toMatchObject({ allow: false, reply: { type: 'backend:response' } })
    expect(spectatorVerdict({ type: 'db:query', reqId: 8 })).toMatchObject({ allow: false, reply: { type: 'db:response' } })
  })

  it('drops writes that expect no answer', () => {
    expect(spectatorVerdict({ type: 'state:set' })).toEqual({ allow: false, reply: null })
    expect(spectatorVerdict({ type: 'site:open' })).toEqual({ allow: false, reply: null })
  })

  it('keeps the chrome working', () => {
    for (const type of ['ready', 'boot:done', 'log', 'error', 'focus', 'bus:emit', 'data:subscribe']) {
      expect(spectatorVerdict({ type })).toEqual({ allow: true })
    }
  })
})
