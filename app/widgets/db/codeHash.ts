// Content addressing for widget code — pure, so both storage drivers and the server can
// use it (same reason pruneVersions and plainChat live beside it).
//
// WHY A HASH IS NEEDED AT ALL. Version ids are RE-MINTED on every copy: createWidgetRecord
// deliberately gives a deployed/installed widget fresh version ids so the copy's
// version-keyed logs never collide with the source's. That is correct, but it means a
// version id cannot answer "is this the same code the original author published?" — and that
// is precisely the question install → modify → republish lineage has to answer. A content
// hash is stable across copies by construction.
//
// It also makes tampering detectable: a stamped hash that no longer matches the code means
// the code was altered after it was committed, which an immutable history must be able to say.
//
// NOT a security primitive on its own: it is computed and stored client-side, so it detects
// accident and drift, not a determined forger. The non-forgeable record of a published
// version is the server-stamped marketplace_assets row.

/**
 * FNV-1a, 64-bit, hex. Chosen over SubtleCrypto deliberately: this must be SYNCHRONOUS.
 * Every commit path (addVersion in two drivers, the server's persistBuildResult) is already
 * an atomic read-modify-write, and threading an await through them to hash a string would be
 * a real complication for no benefit — collision resistance against an adversary is not what
 * this is for (see the module note above).
 *
 * Normalizes line endings so the same code committed on Windows and macOS hashes equal.
 */
export function hashWidgetCode(code: string): string {
  const text = code.replace(/\r\n/g, '\n')
  // 64-bit FNV-1a via two 32-bit halves — BigInt would be slower and this runs on every
  // commit. Offset basis / prime are the standard 32-bit constants, applied to two lanes
  // seeded differently so the halves don't correlate.
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 ^= c
    // h1 *= 16777619, in 32-bit shift-add form (Math.imul keeps it exact).
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= c + i
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

/** Does this version's code still match the hash stamped on it? `true` when there is no
 *  hash to check against (versions predating provenance are not "tampered"). */
export function codeMatchesHash(code: string, codeHash?: string): boolean {
  if (!codeHash) return true
  return hashWidgetCode(code) === codeHash
}
