// @vitest-environment node
//
// The uptime probe. It is worth a test for one reason: this file was EMPTY, and
// an empty module is not an absent route — Nitro registers it anyway and h3
// throws "Invalid lazy handler result" on every request. Nothing caught that,
// because the only assertions about /api/health were in the middleware suites,
// which check that the path is EXEMPTED rather than that it answers.
//
// So this asserts the thing those suites cannot: that there is a handler here at
// all, and that it responds without touching anything that could be down.

import { describe, it, expect, vi, beforeAll } from 'vitest'
import { defineEventHandler, setResponseHeader } from 'h3'

let health: (event: unknown) => unknown

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.setResponseHeader = setResponseHeader
  health = ((await import('~~/server/api/health.get')).default) as typeof health
})

/** A minimal H3Event: enough for setResponseHeader, nothing more. */
function fakeEvent() {
  const headers: Record<string, string> = {}
  return {
    event: { node: { res: { setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v } } } },
    headers
  }
}

describe('GET /api/health', () => {
  // The regression itself: an empty module exports nothing, and the route 500s.
  it('exports a handler', () => {
    expect(typeof health).toBe('function')
  })

  // Synchronous on purpose: a probe that awaits anything can hang.
  it('answers ok, without awaiting anything', () => {
    const { event } = fakeEvent()
    const result = health(event)

    expect(result).toEqual({ ok: true })
    expect(result).not.toBeInstanceOf(Promise)
  })

  // A cached 200 would keep reporting healthy through an outage.
  it('forbids caching the answer', () => {
    const { event, headers } = fakeEvent()
    health(event)

    expect(headers['cache-control']).toBe('no-store')
  })

  // The point of a probe is that it can answer when the rest is broken. If this
  // ever starts reading the database or the session, it stops being one.
  it('reads nothing from the request', () => {
    const trap = new Proxy({ node: { res: { setHeader: () => {} } } }, {
      get(target, prop) {
        if (prop === 'node') return target.node
        throw new Error(`health probe touched event.${String(prop)}`)
      }
    })

    expect(health(trap)).toEqual({ ok: true })
  })

  it('needs no network', () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(() => { throw new Error('health probe made a network call') }) as unknown as typeof fetch
    try {
      expect(health(fakeEvent().event)).toEqual({ ok: true })
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
