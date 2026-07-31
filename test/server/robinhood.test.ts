// @vitest-environment node
//
// Unit tests for the server-only Robinhood Ed25519 helpers in
// server/utils/robinhood.ts: PKCS8 key construction from the base64 seed (32-
// and 64-byte forms), the auth-message layout, and the signature itself — with
// a KNOWN-ANSWER assertion (Ed25519 is deterministic, so a fixed seed + fixed
// message always yields the same base64 signature) plus a crypto.verify
// round-trip against the derived public key.

import { describe, it, expect } from 'vitest'
import { createPublicKey, verify } from 'node:crypto'
import { robinhoodAuthMessage, robinhoodPrivateKey, robinhoodSign, ROBINHOOD_HOST } from '~~/server/utils/robinhood'

// 32 bytes of 0x07 — a fixed, throwaway test seed.
const SEED_B64 = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
// The same key in nacl's 64-byte secret-key form (seed || publicKey).
const NACL64_B64 = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwfqSmxj4pxSCr71UHsTLsX5lUd2rr6+e5JCHuppFEbSLA=='

const MESSAGE = 'test-api-key1700000000/api/v1/crypto/trading/accounts/GET'
// Precomputed with node:crypto for SEED_B64 + MESSAGE (deterministic).
const KNOWN_SIGNATURE = 'VN+uESHLPh9xMwL57GNUM0FcvXk181EoLykOyhHi+3SOoPbeUImAAr+oCMOxyk0nERKynlzZ+n2zeCyB3pZRCw=='

describe('robinhoodAuthMessage', () => {
  it('concatenates api key + timestamp + path + METHOD + body, path including the query', () => {
    expect(robinhoodAuthMessage('test-api-key', '1700000000', '/api/v1/crypto/trading/accounts/', 'get')).toBe(MESSAGE)
    expect(
      robinhoodAuthMessage('k', '1', '/api/v1/crypto/marketdata/best_bid_ask/?symbol=BTC-USD', 'GET')
    ).toBe('k1/api/v1/crypto/marketdata/best_bid_ask/?symbol=BTC-USDGET')
    expect(robinhoodAuthMessage('k', '1', '/p', 'POST', '{"a":1}')).toBe('k1/pPOST{"a":1}')
  })
})

/** node:crypto accepts a KeyObject here, but the @types/node overloads this
 *  project resolves list only the binary/JWK inputs. */
const publicKeyOf = (key: ReturnType<typeof robinhoodPrivateKey>) =>
  createPublicKey(key as unknown as Parameters<typeof createPublicKey>[0])

describe('robinhoodPrivateKey', () => {
  it('builds the same key from the 32-byte seed and the 64-byte nacl form', () => {
    const a = publicKeyOf(robinhoodPrivateKey(SEED_B64)).export({ format: 'der', type: 'spki' })
    const b = publicKeyOf(robinhoodPrivateKey(NACL64_B64)).export({ format: 'der', type: 'spki' })
    expect(Buffer.compare(a as Buffer, b as Buffer)).toBe(0)
  })

  it('rejects anything that is not a 32/64-byte base64 key', () => {
    expect(() => robinhoodPrivateKey('')).toThrow(/base64 Ed25519/)
    expect(() => robinhoodPrivateKey('c2hvcnQ=')).toThrow(/base64 Ed25519/) // "short"
  })
})

describe('robinhoodSign', () => {
  it('matches the known-answer signature for the fixed seed + message', () => {
    expect(robinhoodSign(SEED_B64, MESSAGE)).toBe(KNOWN_SIGNATURE)
  })

  it('verifies against the public key derived from the same seed', () => {
    const sig = Buffer.from(robinhoodSign(SEED_B64, MESSAGE), 'base64')
    const pub = publicKeyOf(robinhoodPrivateKey(SEED_B64))
    expect(verify(null, Buffer.from(MESSAGE, 'utf8'), pub, sig)).toBe(true)
    // A tampered message must NOT verify.
    expect(verify(null, Buffer.from(`${MESSAGE}x`, 'utf8'), pub, sig)).toBe(false)
  })
})

describe('ROBINHOOD_HOST', () => {
  it('targets the official crypto trading host only', () => {
    expect(ROBINHOOD_HOST).toBe('https://trading.robinhood.com')
  })
})
