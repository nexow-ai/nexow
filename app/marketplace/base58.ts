// base58, on its own, importable from anywhere.
//
// It used to live in `marketplace/solana.ts`, which is explicitly "the browser half
// of the payment rail" — it reaches for a Phantom provider and imports `~/`-aliased
// modules that server code in this repo deliberately does not rely on (see
// `server/utils/solana.ts`, which reaches for `../../app/marketplace/usdc` by
// relative path). Verifying a seller's signature needs the DECODER on the server and
// nothing else from that file, so the codec moved here, where it depends on nothing.
//
// `solana.ts` still exports `base58` / `base58Decode` — same names, same behaviour,
// now thin wrappers — so every existing caller is untouched.

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Bytes → base58, the encoding every Solana key and signature is read in. Leading
 *  zero bytes become leading '1's, which is what makes the encoding round-trip. */
export function base58Encode(bytes: Uint8Array): string {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)

  let out = ''
  while (value > 0n) {
    const remainder = Number(value % 58n)
    out = BASE58_ALPHABET[remainder] + out
    value /= 58n
  }
  for (const byte of bytes) {
    if (byte !== 0) break
    out = `1${out}`
  }
  return out || '1'
}

/**
 * base58 → bytes. Throws on a character outside the alphabet rather than returning
 * garbage: a mangled payload must fail loudly, not decode to nonsense.
 *
 * Throws a plain Error. `solana.ts` re-throws it as a PayError for the checkout
 * paths that catch one; the server wants an ordinary failure.
 */
export function base58Decode(text: string): Uint8Array {
  let value = 0n
  for (const char of text) {
    const index = BASE58_ALPHABET.indexOf(char)
    if (index < 0) throw new Error(`invalid base58 character: ${char}`)
    value = value * 58n + BigInt(index)
  }

  const bytes: number[] = []
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn))
    value >>= 8n
  }
  for (const char of text) {
    if (char !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

/**
 * Decode and insist on an exact byte length, which is the only form worth using on
 * untrusted input: a Solana public key is 32 bytes and an ed25519 signature is 64,
 * and `base58Decode` alone would happily hand back three bytes for "abc". Returns
 * null instead of throwing so a caller can answer 400 without a try/catch.
 */
export function base58DecodeExact(text: string, length: number): Uint8Array | null {
  let bytes: Uint8Array
  try {
    bytes = base58Decode(text)
  } catch {
    return null
  }
  return bytes.length === length ? bytes : null
}
