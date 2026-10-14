// @vitest-environment node
//
// What the page does with an "open this" request from the service worker. The point of
// the whole feature is that a notification tap never costs a page load, so the cases
// that matter are the ones where the answer is "stay here and apply the query".

import { describe, it, expect } from 'vitest'
import { OPEN_MESSAGE_TYPE, planOpenRequest } from '~/native/openRequest'

const ORIGIN = 'https://x.nexow.ai'

describe('planOpenRequest', () => {
  it('applies a dashboard link in place while the dashboard is showing', () => {
    expect(planOpenRequest(`${ORIGIN}/?panel=bots`, ORIGIN, '/')).toEqual({
      kind: 'query',
      query: { panel: 'bots' }
    })
  })

  it('accepts the relative form the push payload carries', () => {
    expect(planOpenRequest('/?copilot', ORIGIN, '/')).toEqual({ kind: 'query', query: { copilot: '' } })
  })

  it('keeps every key of a multi-key link, later duplicates winning', () => {
    const plan = planOpenRequest(`${ORIGIN}/?x=2&y=1&account=plans&x=3`, ORIGIN, '/')
    expect(plan).toEqual({ kind: 'query', query: { x: '3', y: '1', account: 'plans' } })
  })

  it('treats a bare "/" (a plain "bring the window forward") as an empty query, not a navigation', () => {
    expect(planOpenRequest('/', ORIGIN, '/')).toEqual({ kind: 'query', query: {} })
  })

  it('navigates when the dashboard is not what is showing', () => {
    expect(planOpenRequest('/?panel=bots', ORIGIN, '/community')).toEqual({ kind: 'route', to: '/?panel=bots' })
    expect(planOpenRequest('/?copilot', ORIGIN, '/docs/changelog')).toEqual({ kind: 'route', to: '/?copilot' })
  })

  it('navigates to a different page of the app, keeping its query and hash', () => {
    expect(planOpenRequest('/community/feed?tag=btc#top', ORIGIN, '/')).toEqual({
      kind: 'route',
      to: '/community/feed?tag=btc#top'
    })
  })

  it('refuses another origin (a notification must never steer the app off-site)', () => {
    expect(planOpenRequest('https://evil.example/?panel=bots', ORIGIN, '/')).toBeNull()
    expect(planOpenRequest('//evil.example/steal', ORIGIN, '/')).toBeNull()
  })

  it('refuses things that are not URLs the app wrote', () => {
    expect(planOpenRequest(undefined, ORIGIN, '/')).toBeNull()
    expect(planOpenRequest(null, ORIGIN, '/')).toBeNull()
    expect(planOpenRequest(42, ORIGIN, '/')).toBeNull()
    expect(planOpenRequest('', ORIGIN, '/')).toBeNull()
    expect(planOpenRequest(`/?q=${'a'.repeat(3000)}`, ORIGIN, '/')).toBeNull()
  })

  it('does not execute script URLs', () => {
    expect(planOpenRequest('javascript:alert(1)', ORIGIN, '/')).toBeNull()
  })

  it('exposes the message type the worker re-states', () => {
    expect(OPEN_MESSAGE_TYPE).toBe('nexow:open')
  })
})
