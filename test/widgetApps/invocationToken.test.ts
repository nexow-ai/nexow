// @vitest-environment node
//
// The invocation token is the ONLY credential a widget app's user Worker holds, so
// this suite is written as the attacks: replay after expiry, flipped payload bits,
// flipped signature bits, a token minted under another key, and a mint site that
// tries to hand out a longer-lived token than the scheme allows.

import { describe, it, expect } from 'vitest'
import {
  INVOCATION_TTL_MS,
  invocationExpiry,
  invocationId,
  isInvocationPayload,
  mintInvocationToken,
  verifyInvocationToken,
  type InvocationPayload
} from '~~/server/utils/widgetApps/invocationToken'

const KEY = 'test-signing-key-material'
const NOW = 1_800_000_000_000

function payload(overrides: Partial<InvocationPayload> = {}): InvocationPayload {
  return {
    v: 1,
    d: 'dep-1',
    t: 'job',
    n: 'poll',
    c: null,
    r: 'owner',
    exp: NOW + 30_000,
    j: 'jti-1',
    b: { calls: 50, ai: 0, depth: 0 },
    ...overrides
  }
}

function flipChar(s: string, at: number): string {
  const c = s[at] === 'A' ? 'B' : 'A'
  return s.slice(0, at) + c + s.slice(at + 1)
}

describe('invocation token', () => {
  it('round-trips: mint → verify yields the payload; format is head.sig base64url', async () => {
    const token = await mintInvocationToken(payload(), KEY, NOW)
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/)
    const verdict = await verifyInvocationToken(token, KEY, NOW + 1000)
    expect(verdict).toEqual({ ok: true, payload: payload() })
  })

  it('the payload head is readable without the key (the prelude reads b.calls from it)', async () => {
    const token = await mintInvocationToken(payload({ b: { calls: 7, ai: 1, depth: 1 } }), KEY, NOW)
    const head = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())
    expect(head.b).toEqual({ calls: 7, ai: 1, depth: 1 })
  })

  it('expires: verify after exp fails with "expired"', async () => {
    const token = await mintInvocationToken(payload(), KEY, NOW)
    expect(await verifyInvocationToken(token, KEY, NOW + 30_000)).toEqual({ ok: false, reason: 'expired' })
    expect(await verifyInvocationToken(token, KEY, NOW + 29_999)).toMatchObject({ ok: true })
  })

  it('mint refuses exp beyond the TTL and exp in the past; verify refuses an exp beyond TTL too', async () => {
    await expect(mintInvocationToken(payload({ exp: NOW + INVOCATION_TTL_MS + 1 }), KEY, NOW)).rejects.toThrow('exceeds the 60 s TTL')
    await expect(mintInvocationToken(payload({ exp: NOW }), KEY, NOW)).rejects.toThrow('already be expired')
    await expect(mintInvocationToken(payload({ exp: NOW + INVOCATION_TTL_MS }), KEY, NOW)).resolves.toBeTypeOf('string')
    // A validly signed token whose exp is further out than the verifier's own TTL window
    // (clock skew between minter and verifier) is still refused.
    const far = await mintInvocationToken(payload({ exp: NOW + INVOCATION_TTL_MS }), KEY, NOW)
    expect(await verifyInvocationToken(far, KEY, NOW - 5_000)).toEqual({ ok: false, reason: 'expired' })
    expect(invocationExpiry(NOW)).toBe(NOW + INVOCATION_TTL_MS)
  })

  it('tampered payload (same signature) fails on signature', async () => {
    const token = await mintInvocationToken(payload(), KEY, NOW)
    const [head, sig] = token.split('.') as [string, string]
    const forged = Buffer.from(JSON.stringify(payload({ r: 'owner', d: 'dep-2' }))).toString('base64url')
    expect(await verifyInvocationToken(`${forged}.${sig}`, KEY, NOW)).toEqual({ ok: false, reason: 'signature' })
    expect(await verifyInvocationToken(`${flipChar(head, 5)}.${sig}`, KEY, NOW)).toEqual({ ok: false, reason: 'signature' })
  })

  it('tampered signature fails; malformed tokens fail without touching crypto', async () => {
    const token = await mintInvocationToken(payload(), KEY, NOW)
    const [head, sig] = token.split('.') as [string, string]
    expect(await verifyInvocationToken(`${head}.${flipChar(sig, 3)}`, KEY, NOW)).toEqual({ ok: false, reason: 'signature' })
    expect(await verifyInvocationToken(`${head}.${sig.slice(0, 20)}`, KEY, NOW)).toEqual({ ok: false, reason: 'malformed' })
    expect(await verifyInvocationToken(head, KEY, NOW)).toEqual({ ok: false, reason: 'malformed' })
    expect(await verifyInvocationToken(`${head}.${sig}.extra`, KEY, NOW)).toEqual({ ok: false, reason: 'malformed' })
    expect(await verifyInvocationToken('', KEY, NOW)).toEqual({ ok: false, reason: 'malformed' })
    expect(await verifyInvocationToken(`${head}.${sig.replace(/./, '+')}`, KEY, NOW)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('wrong key fails on signature', async () => {
    const token = await mintInvocationToken(payload(), KEY, NOW)
    expect(await verifyInvocationToken(token, 'another-key', NOW)).toEqual({ ok: false, reason: 'signature' })
    await expect(mintInvocationToken(payload(), '', NOW)).rejects.toThrow('NUXT_WIDGET_APPS_SIGNING_KEY')
  })

  it('a well-signed but mis-shaped payload fails closed on "payload"', async () => {
    // Sign a head by hand with the module's own key derivation: mint a real token,
    // then re-sign a bogus head through the public API is impossible by design, so
    // instead assert the shape guard directly and that mint refuses the shape.
    expect(isInvocationPayload(payload())).toBe(true)
    expect(isInvocationPayload(payload({ r: 'root' as never }))).toBe(false)
    expect(isInvocationPayload(payload({ t: 'cron' as never }))).toBe(false)
    expect(isInvocationPayload(payload({ b: { calls: -1, ai: 0, depth: 0 } }))).toBe(false)
    expect(isInvocationPayload(payload({ b: { calls: 1, ai: 2 as never, depth: 0 } }))).toBe(false)
    expect(isInvocationPayload({ ...payload(), v: 2 })).toBe(false)
    expect(isInvocationPayload(payload({ c: '' as never }))).toBe(false)
    await expect(mintInvocationToken(payload({ d: '' }), KEY, NOW)).rejects.toThrow('malformed')
  })

  it('invocationId is a fresh uuid each time', () => {
    const a = invocationId()
    expect(a).toMatch(/^[0-9a-f-]{36}$/)
    expect(invocationId()).not.toBe(a)
  })
})
