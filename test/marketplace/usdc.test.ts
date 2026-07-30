// The money primitives. Every one of these is a place where being casually wrong
// costs somebody real USDC, so the tests care about the boring edges: decimals that
// don't survive binary floating point, amounts with more precision than the token
// has, and addresses that merely look plausible.

import { describe, it, expect } from 'vitest'
import {
  MAX_PRICE_USDC,
  USDC_DECIMALS,
  formatUsdc,
  fromBaseUnits,
  isSolanaAddress,
  memoMatchesOrder,
  orderMemo,
  parsePrice,
  shortAddress,
  toBaseUnits,
  explorerTxUrl
} from '~/marketplace/usdc'

describe('parsePrice', () => {
  it('accepts what a person types, including a comma decimal', () => {
    expect(parsePrice('20')).toBe(20)
    expect(parsePrice(' 19.99 ')).toBe(19.99)
    expect(parsePrice('19,99')).toBe(19.99)
    expect(parsePrice(0)).toBe(0)
  })

  it('rounds to cents rather than carrying junk precision into a listing', () => {
    expect(parsePrice('10.005')).toBe(10.01)
    expect(parsePrice('0.014')).toBe(0.01)
  })

  it('rejects anything that is not a usable price', () => {
    expect(parsePrice('')).toBeNull()
    expect(parsePrice('abc')).toBeNull()
    expect(parsePrice('-5')).toBeNull()
    expect(parsePrice('1e5')).toBeNull()
    expect(parsePrice(null)).toBeNull()
    expect(parsePrice(MAX_PRICE_USDC + 1)).toBeNull()
  })
})

describe('toBaseUnits', () => {
  it('converts without going through floating point', () => {
    expect(toBaseUnits(20)).toBe(20_000_000n)
    expect(toBaseUnits('0.1')).toBe(100_000n)
    // 0.1 + 0.2 is the canonical float trap; the string path must not care.
    expect(toBaseUnits('0.3')).toBe(300_000n)
    expect(toBaseUnits('1234.56')).toBe(1_234_560_000n)
  })

  it('refuses more precision than USDC has, rather than silently truncating', () => {
    expect(() => toBaseUnits('0.0000001')).toThrow()
    // Trailing zeros past the precision are not a loss, so they are fine.
    expect(toBaseUnits('1.5000000')).toBe(1_500_000n)
  })

  it('refuses anything that is not a plain non-negative decimal', () => {
    expect(() => toBaseUnits('-1')).toThrow()
    expect(() => toBaseUnits('abc')).toThrow()
  })

  it('round-trips through fromBaseUnits', () => {
    for (const amount of ['20', '0.5', '19.99', '1234.56']) {
      expect(fromBaseUnits(toBaseUnits(amount))).toBeCloseTo(Number(amount), USDC_DECIMALS)
    }
  })
})

describe('formatUsdc', () => {
  it('drops trailing zeros on whole prices and keeps cents otherwise', () => {
    expect(formatUsdc(20)).toBe('20 USDC')
    expect(formatUsdc(19.5)).toBe('19.50 USDC')
    expect(formatUsdc(0)).toBe('0 USDC')
  })
})

describe('isSolanaAddress', () => {
  it('accepts a base58 address of the right length', () => {
    expect(isSolanaAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(true)
  })

  it('rejects the near-misses that would send money nowhere', () => {
    expect(isSolanaAddress('')).toBe(false)
    expect(isSolanaAddress('too-short')).toBe(false)
    // 0, O, I and l are not in the base58 alphabet.
    expect(isSolanaAddress('0OIl'.repeat(9))).toBe(false)
    // An Ethereum address is the most likely wrong paste.
    expect(isSolanaAddress('0x71C7656EC7ab88b098defB751B7401B5f6d8976F')).toBe(false)
    expect(isSolanaAddress(null)).toBe(false)
  })
})

describe('order memo', () => {
  const order = '3f2a1b0c-1111-2222-3333-444455556666'

  it('matches a memo whatever wrapper the RPC put around it', () => {
    expect(memoMatchesOrder(orderMemo(order), order)).toBe(true)
    expect(memoMatchesOrder(`Program log: Memo (len 42): "${orderMemo(order)}"`, order)).toBe(true)
  })

  it('does not match another order, or nothing at all', () => {
    expect(memoMatchesOrder(orderMemo('other-order'), order)).toBe(false)
    expect(memoMatchesOrder('', order)).toBe(false)
    expect(memoMatchesOrder(null, order)).toBe(false)
    expect(memoMatchesOrder(orderMemo(order), '')).toBe(false)
  })
})

describe('display helpers', () => {
  it('shortens an address without losing its identity', () => {
    expect(shortAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe('EPjF…Dt1v')
    expect(shortAddress('short')).toBe('short')
  })

  it('links to the right cluster', () => {
    expect(explorerTxUrl('sig')).toBe('https://solscan.io/tx/sig')
    expect(explorerTxUrl('sig', 'devnet')).toBe('https://solscan.io/tx/sig?cluster=devnet')
  })
})
