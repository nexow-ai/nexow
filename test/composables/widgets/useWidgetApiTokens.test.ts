// @vitest-environment node
//
// API tokens. One invariant carries the whole feature:
//
//   the browser hashes the token, the server looks it up by hash — so if the two
//   digests ever disagree, NO token can authenticate, and the failure looks like
//   "your token is invalid" rather than like a bug.
//
// The browser side uses crypto.subtle (it runs in a page); the server side uses
// node:crypto (it runs in Nitro, and never sees a plaintext token at all). Two
// implementations of the same thing is exactly the shape that drifts, so it is
// pinned here.

import { describe, it, expect } from 'vitest'
import { hashTokenInBrowser, generateToken } from '~/composables/widgets/useWidgetApiTokens'
import { hashApiToken, classifyBearer, API_TOKEN_PREFIX } from '~~/server/utils/widgetApi/request'

describe('the browser and the server agree on a token hash', () => {
  it.each([
    'nxw_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'nxw_0123456789-_abcdefghijklmnopqrstuvwxyz',
    generateToken(new Uint8Array(32).fill(7))
  ])('digests %s identically', async (token) => {
    expect(await hashTokenInBrowser(token)).toBe(hashApiToken(token))
  })

  it('produces the hex shape the migration constrains', async () => {
    const hash = await hashTokenInBrowser(generateToken())
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('generateToken', () => {
  it('carries the greppable prefix a leak scanner looks for', () => {
    expect(generateToken().startsWith(API_TOKEN_PREFIX)).toBe(true)
  })

  it('is url-safe — no +, / or = to break a shell or a query string', () => {
    for (let i = 0; i < 20; i++) {
      expect(generateToken()).toMatch(/^nxw_[A-Za-z0-9_-]+$/)
    }
  })

  it('produces a token the route will accept as a bearer', () => {
    const token = generateToken()
    expect(classifyBearer(`Bearer ${token}`)).toEqual({ kind: 'token', token })
  })

  it('is different every time', () => {
    const seen = new Set(Array.from({ length: 50 }, () => generateToken()))
    expect(seen.size).toBe(50)
  })

  it('is deterministic for a given random source, so this test can assert it', () => {
    const a = generateToken(new Uint8Array(32).fill(1))
    const b = generateToken(new Uint8Array(32).fill(1))
    expect(a).toBe(b)
  })
})
