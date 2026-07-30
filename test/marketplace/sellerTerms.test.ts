// Accepting the seller terms produces one durable artefact: a wallet signature over
// a message. Both halves have to be exactly right for it to mean anything later.
//
//   * the MESSAGE must be reproducible — whoever inspects the stored signature in a
//     year has to be able to reconstruct byte-for-byte what was signed, so nothing
//     variable may leak into it
//   * the ENCODING must be the one Solana uses — a signature stored in the wrong
//     base58 is not a signature, it is a string

import { describe, it, expect } from 'vitest'
import { TERMS_VERSION, termsMessage } from '~/composables/marketplace/useSellerSetup'
import { base58 } from '~/marketplace/solana'

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'

describe('the message a seller signs', () => {
  it('names the version and the payout wallet', () => {
    const message = termsMessage(WALLET)
    expect(message).toContain(`v${TERMS_VERSION}`)
    expect(message).toContain(WALLET)
  })

  it('states the three things that cannot be undone later', () => {
    const message = termsMessage(WALLET).toLowerCase()
    expect(message).toContain('directly')
    expect(message).toContain('no cut')
    expect(message).toContain('cannot reverse')
  })

  // The whole value of a stored signature is that the signed text can be rebuilt.
  // A timestamp or a nonce in here would make it unverifiable forever.
  it('is reproducible — same inputs, same bytes', () => {
    expect(termsMessage(WALLET)).toBe(termsMessage(WALLET))
  })

  it('changes when the version does, so a bump really requires a new signature', () => {
    expect(termsMessage(WALLET, 1)).not.toBe(termsMessage(WALLET, 2))
  })

  it('changes when the wallet does — the address is part of what is agreed', () => {
    expect(termsMessage(WALLET)).not.toBe(termsMessage('11111111111111111111111111111112'))
  })
})

describe('base58', () => {
  it('encodes the canonical vectors', () => {
    expect(base58(new Uint8Array([0]))).toBe('1')
    expect(base58(new Uint8Array([1]))).toBe('2')
    expect(base58(new Uint8Array([57]))).toBe('z')
    expect(base58(new Uint8Array([58]))).toBe('21')
  })

  it('encodes "Hello World!" as bitcoin\'s reference implementation does', () => {
    expect(base58(new TextEncoder().encode('Hello World!'))).toBe('2NEpo7TZRRrLZSi2U')
  })

  // Leading zeros carry no numeric weight, so without this rule two different byte
  // strings would encode identically.
  it('preserves leading zero bytes as leading ones', () => {
    expect(base58(new Uint8Array([0, 0, 1]))).toBe('112')
    expect(base58(new Uint8Array([0, 0, 0]))).toBe('111')
  })

  it('produces a 64-byte signature in the length range Solana signatures occupy', () => {
    const signature = new Uint8Array(64).fill(200)
    const encoded = base58(signature)
    expect(encoded.length).toBeGreaterThanOrEqual(64)
    expect(encoded.length).toBeLessThanOrEqual(120)
    expect(encoded).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/)
  })
})
