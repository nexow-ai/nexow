// Make a document payload storable in a Postgres jsonb column.
//
// jsonb refuses two things a JS string can legally hold: the NUL character
// ("unsupported Unicode escape sequence") and a lone UTF-16 surrogate, i.e. half of an
// emoji left behind by a .slice() or by an API that truncated its text ("Unicode low
// surrogate must follow a high surrogate"). Either one makes PostgREST reject the WHOLE
// upsert, so one bad string from a widget's fetched data used to fail every row sent
// with it. Both are replaced with U+FFFD, the replacement character, which is what a
// UTF-8 decoder shows for the same damage.
//
// Copy-on-write: the input is never mutated, and an input with nothing to repair comes
// back as the same reference (the common case costs one regex test per string).

// No `u` flag on purpose: without it the regex sees UTF-16 code units, so it can find a
// surrogate that has no partner. A well-formed pair is skipped by the lookarounds.
const BAD = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
const BAD_ALL = new RegExp(BAD.source, 'g')

function fixString(s: string): string {
  return BAD.test(s) ? s.replace(BAD_ALL, '�') : s
}

/** One string, repaired the same way (the same reference when nothing needed it). For
 *  text that is about to enter something durable — a tool result the model will see and a
 *  checkpoint will store — so what is stored is byte-for-byte what was sent. */
export function pgSafeText(s: string): string {
  return fixString(s)
}

export function pgSafe<T>(value: T): T {
  return repair(value) as T
}

function repair(value: unknown): unknown {
  if (typeof value === 'string') return fixString(value)
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    let out: unknown[] | null = null
    for (let i = 0; i < value.length; i++) {
      const next = repair(value[i])
      if (next !== value[i]) {
        out ??= value.slice()
        out[i] = next
      }
    }
    return out ?? value
  }
  // Plain data only: anything else (Date, typed arrays) is left to JSON.stringify,
  // which is what serializes it on the wire anyway.
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  let out: Record<string, unknown> | null = null
  for (const [key, child] of Object.entries(value)) {
    const nextKey = fixString(key)
    const next = repair(child)
    if (nextKey !== key || next !== child) {
      out ??= { ...(value as Record<string, unknown>) }
      if (nextKey !== key) delete out[key]
      out[nextKey] = next
    }
  }
  return out ?? value
}
