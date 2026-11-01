// The DAO's two server keys, loaded from env secrets.
//
// Accepted formats: the Solana CLI JSON array (`[12,34,…]`, 64 bytes) or a base58
// string of the 64-byte secret key. Anything else is a configuration error and the
// DAO refuses to sign — a malformed key must never fall back to a generated one.

import { Keypair } from '@solana/web3.js'
import { base58DecodeExact } from '../../../app/marketplace/base58'
import type { DaoSettings } from './settings'

const cache = new Map<string, Keypair>()

export function keypairFromSecret(secret: string): Keypair {
  const cached = cache.get(secret)
  if (cached) return cached
  let bytes: Uint8Array | null = null
  const trimmed = secret.trim()
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as unknown
      if (Array.isArray(arr) && arr.length === 64 && arr.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
        bytes = Uint8Array.from(arr as number[])
      }
    } catch {
      bytes = null
    }
  } else {
    bytes = base58DecodeExact(trimmed, 64)
  }
  if (!bytes) throw new Error('DAO key is not a 64-byte Solana secret key')
  const keypair = Keypair.fromSecretKey(bytes)
  cache.set(secret, keypair)
  return keypair
}

export function feePayerKey(settings: DaoSettings): Keypair {
  return keypairFromSecret(settings.feePayerSecret)
}

export function mintAuthorityKey(settings: DaoSettings): Keypair {
  return keypairFromSecret(settings.mintAuthoritySecret)
}
