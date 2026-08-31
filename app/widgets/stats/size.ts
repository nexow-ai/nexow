// Rough payload sizing for the Stats tab's network accounting.
//
// Runs inside the bridge's post() hot path for every data reply, so it must be
// bounded: JSON.stringify on a 5MB ctx.data.http body or a 10k-candle history
// would allocate the whole string just to read .length. Instead: strings and
// buffers are counted directly, long arrays are sampled and extrapolated (candle
// histories are arrays of same-shaped rows, so a sample is representative), and
// a global node budget caps the walk on any shape — including cyclic ones, since
// every visit spends budget.

const NODE_BUDGET = 2048
const ARRAY_SAMPLE = 32

export function roughByteSize(value: unknown): number {
  let budget = NODE_BUDGET
  function sz(v: unknown): number {
    if (budget-- <= 0) return 0
    if (v == null) return 4
    const t = typeof v
    if (t === 'string') return (v as string).length
    if (t === 'number') return 8
    if (t === 'boolean') return 4
    if (t !== 'object') return 8
    if (ArrayBuffer.isView(v)) return (v as ArrayBufferView).byteLength
    if (v instanceof ArrayBuffer) return v.byteLength
    if (Array.isArray(v)) {
      const n = v.length
      if (n === 0) return 2
      if (n > ARRAY_SAMPLE) {
        const step = Math.floor(n / ARRAY_SAMPLE) || 1
        let total = 0
        let count = 0
        for (let i = 0; i < n && count < ARRAY_SAMPLE; i += step) {
          total += sz(v[i])
          count++
        }
        return count > 0 ? Math.round((total / count) * n) : 0
      }
      let total = 2
      for (const item of v) total += sz(item)
      return total
    }
    let total = 2
    const rec = v as Record<string, unknown>
    for (const k in rec) total += k.length + sz(rec[k])
    return total
  }
  return sz(value)
}
