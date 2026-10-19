// Canonical JSON: every object's keys in sorted order at every level, so the text
// is a pure function of the VALUE and nothing else.
//
// Why hand-rolled: `JSON.stringify(doc, null, 2)` round-trips, but it does not give
// a stable hash — a value that came back from Postgres jsonb does not keep the key
// order it went in with. Two devices holding the same document would then compute
// two different content hashes for identical values, and a version rail would call
// one of them tampered. Manifest serialization (app.json) and bot.json both hash
// through this so they agree across devices. DOM-free, dependency-free.

/** JSON with every object's keys in sorted order. `undefined` properties are
 *  dropped (as JSON.stringify does); arrays keep their order; nested levels are
 *  indented by `indent` spaces, with `[]`/`{}` for empties. */
export function stableStringify(value: unknown, indent = 2, depth = 1): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  const pad = ' '.repeat(indent * depth)
  const closePad = ' '.repeat(indent * (depth - 1))
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    const items = value.map((v) => `${pad}${stableStringify(v, indent, depth + 1)}`)
    return `[\n${items.join(',\n')}\n${closePad}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (!entries.length) return '{}'
  const items = entries.map(
    ([k, v]) => `${pad}${JSON.stringify(k)}: ${stableStringify(v, indent, depth + 1)}`
  )
  return `{\n${items.join(',\n')}\n${closePad}}`
}
