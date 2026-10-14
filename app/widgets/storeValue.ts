// What `ctx.store.put` accepts: a JSON value of at most 64 KB, stored as its own copy.
//
// The bridge used to do `JSON.parse(JSON.stringify(v))` to take the copy and then
// `JSON.stringify(copy)` AGAIN just to measure it — two serializations of the value, up to
// 64 KB each, on every put. A widget that records a sample per tick (the pattern
// docs/widget-docs-and-files.md warns about, and the one that produced the tombstone pile-up)
// paid that per sample. One stringify serves both: its string is the size, and parsing it is
// the copy.

/** Largest value (as JSON text) a single key may hold. */
export const STORE_VALUE_MAX_CHARS = 64_000

/**
 * The value to persist for a `ctx.store.put`, as a fresh JSON-shaped copy.
 * `undefined` stores as `null`. Throws the two errors the widget sees, with the same text
 * the bridge has always used: not serializable, or too large.
 */
export function storeValueCopy(raw: unknown): unknown {
  if (raw === undefined) return null
  let json: string | undefined
  try {
    json = JSON.stringify(raw)
  } catch {
    throw new Error('ctx.store.put: value must be JSON-serializable')
  }
  // A bare function/symbol stringifies to `undefined` (no throw): not a JSON value either.
  if (json === undefined) throw new Error('ctx.store.put: value must be JSON-serializable')
  if (json.length > STORE_VALUE_MAX_CHARS) {
    throw new Error('ctx.store.put: value too large (64 KB max per key)')
  }
  return JSON.parse(json)
}
