// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  ACTIVITY_MARKER,
  drainActivity,
  encodeActivity,
  venueFromDocPath,
  type ActivityEvent
} from '~/codegen/activity'
import { USAGE_MARKER, encodeUsageTrailer, splitUsageTrailer, zeroUsage } from '~/codegen/usage'

// The platform proxy interleaves activity records (\x1e + JSON + \n) with code text,
// TURN_RESET (\f) between turns, and a USAGE_MARKER (\x1f) trailer at the end. These
// three control chars must never collide, and records must be strippable at ANY
// chunk boundary before the code text reaches sanitizeCode. Mirrors the reader in
// useAnthropicStream's platform branch so the combined parse is proven end-to-end.
const TURN_RESET = '\f'

/** Reproduce the platform-branch reader over an arbitrary chunking of a stream. */
function runPlatformParse(chunks: string[]) {
  const events: ActivityEvent[] = []
  let codeBuffer = ''
  let pending = ''
  const keepLastTurn = () => {
    const i = codeBuffer.lastIndexOf(TURN_RESET)
    if (i >= 0) codeBuffer = codeBuffer.slice(i + 1)
  }
  const visible = () => {
    const i = codeBuffer.indexOf(USAGE_MARKER)
    return i >= 0 ? codeBuffer.slice(0, i) : codeBuffer
  }
  const snapshots: string[] = []
  for (const chunk of chunks) {
    pending += chunk
    const d = drainActivity(pending)
    pending = d.rest
    events.push(...d.events)
    codeBuffer += d.text
    keepLastTurn()
    snapshots.push(visible())
  }
  const final = drainActivity(pending)
  events.push(...final.events)
  codeBuffer += final.text
  keepLastTurn()
  const { text, usage } = splitUsageTrailer(codeBuffer)
  return { events, code: text, usage, snapshots }
}

/** Split a string into N-char chunks (stresses split markers / records). */
function chunkEvery(s: string, n: number): string[] {
  const out: string[] = []
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n))
  return out
}

describe('activity record round-trip', () => {
  it('encodes and drains each event type', () => {
    const evs: ActivityEvent[] = [
      { t: 'phase', phase: 'thinking' },
      { t: 'thinking', d: 'multi\nline\treasoning with "quotes"' },
      { t: 'tool', name: 'get_venue_doc', input: 'oanda/v20/Order.md' },
      { t: 'tool', name: 'get_venue_doc', input: 'oanda/v20/Order.md', done: true }
    ]
    const wire = evs.map(encodeActivity).join('')
    const { events, text, rest } = drainActivity(wire)
    expect(events).toEqual(evs)
    expect(text).toBe('') // pure records, no code
    expect(rest).toBe('')
  })

  it('a record body never contains a raw marker or newline (JSON escapes control chars)', () => {
    const wire = encodeActivity({ t: 'thinking', d: `has \x1e \x1f \f and \n inside` })
    // Exactly one leading marker + one trailing newline; nothing in between is a control char.
    expect(wire.indexOf(ACTIVITY_MARKER)).toBe(0)
    expect(wire.lastIndexOf(ACTIVITY_MARKER)).toBe(0)
    expect(wire.indexOf('\n')).toBe(wire.length - 1)
    const { events } = drainActivity(wire)
    expect(events).toEqual([{ t: 'thinking', d: 'has \x1e \x1f \f and \n inside' }])
  })

  it('passes code text through untouched and holds an incomplete record', () => {
    const rec = encodeActivity({ t: 'phase', phase: 'writing' })
    const code = 'export async function render(ctx) {\n'
    // Full record + code + a half-arrived record (marker, no newline yet).
    const buf = rec + code + ACTIVITY_MARKER + '{"t":"thinking"'
    const { events, text, rest } = drainActivity(buf)
    expect(events).toEqual([{ t: 'phase', phase: 'writing' }])
    expect(text).toBe(code)
    expect(rest).toBe(ACTIVITY_MARKER + '{"t":"thinking"')
  })

  it('drops a malformed record without throwing', () => {
    const buf = ACTIVITY_MARKER + 'not json' + '\n' + 'code()'
    const { events, text, rest } = drainActivity(buf)
    expect(events).toEqual([])
    expect(text).toBe('code()')
    expect(rest).toBe('')
  })

  it('round-trips a widget code record (chat write_widget) without leaking into code text', () => {
    // The full module — braces, newlines, an activity marker inside a string — is
    // JSON-escaped, so it can never be mistaken for surrounding text or a marker.
    const code = 'export async function render(ctx){\n  ctx.mount.textContent = "hi \x1e there"\n}\n'
    const wire = encodeActivity({ t: 'widget', code }) + 'confirmation text'
    const { events, text, rest } = drainActivity(wire)
    expect(events).toEqual([{ t: 'widget', code }])
    expect(text).toBe('confirmation text')
    expect(rest).toBe('')
  })

  it('drains a widget record split byte-by-byte across chunks', () => {
    const code = 'export async function render(ctx){}\n'
    const wire = encodeActivity({ t: 'widget', code })
    const r = runPlatformParse(chunkEvery(wire, 1))
    expect(r.events).toEqual([{ t: 'widget', code }])
    expect(r.code).toBe('') // the widget rides in the record, never in the code channel
  })

  it('round-trips incremental widget-delta records without leaking into code text', () => {
    const code = 'export async function render(ctx){}\n'
    const wire = encodeActivity({ t: 'widget-delta', code: 'export ' })
      + encodeActivity({ t: 'widget-delta', code })
      + 'confirmation text'
    const { events, text, rest } = drainActivity(wire)
    expect(events).toEqual([
      { t: 'widget-delta', code: 'export ' },
      { t: 'widget-delta', code }
    ])
    expect(text).toBe('confirmation text')
    expect(rest).toBe('')
  })
})

describe('venueFromDocPath', () => {
  it('takes the first path segment', () => {
    expect(venueFromDocPath('oanda/v20/endpoints/Order.md')).toBe('oanda')
    expect(venueFromDocPath('binance/BINANCE.md')).toBe('binance')
    expect(venueFromDocPath('')).toBe('')
  })
})

describe('combined platform stream parse (activity + TURN_RESET + usage trailer)', () => {
  const usage = { ...zeroUsage(), inputTokens: 100, outputTokens: 200 }
  const code = 'export async function render(ctx) {\n  ctx.el.textContent = "hi"\n}\n'
  const stream =
    encodeActivity({ t: 'phase', phase: 'thinking' }) +
    encodeActivity({ t: 'thinking', d: 'Plan the candles.\nNeed OHLC history.' }) +
    encodeActivity({ t: 'tool', name: 'get_venue_doc', input: 'oanda/v20/Instrument.md' }) +
    encodeActivity({ t: 'tool', name: 'get_venue_doc', input: 'oanda/v20/Instrument.md', done: true }) +
    TURN_RESET + // tool turn ends, final code turn begins
    encodeActivity({ t: 'phase', phase: 'writing' }) +
    code +
    encodeUsageTrailer(usage)

  const expectedEvents: ActivityEvent[] = [
    { t: 'phase', phase: 'thinking' },
    { t: 'thinking', d: 'Plan the candles.\nNeed OHLC history.' },
    { t: 'tool', name: 'get_venue_doc', input: 'oanda/v20/Instrument.md' },
    { t: 'tool', name: 'get_venue_doc', input: 'oanda/v20/Instrument.md', done: true },
    { t: 'phase', phase: 'writing' }
  ]

  it('parses as one chunk', () => {
    const r = runPlatformParse([stream])
    expect(r.events).toEqual(expectedEvents)
    expect(r.code).toBe(code)
    expect(r.usage).toEqual(usage)
  })

  it('parses byte-by-byte (worst-case boundaries)', () => {
    const r = runPlatformParse(chunkEvery(stream, 1))
    expect(r.events).toEqual(expectedEvents)
    expect(r.code).toBe(code)
    expect(r.usage).toEqual(usage)
  })

  it('parses at 3-byte and 7-byte chunk sizes', () => {
    for (const n of [3, 7, 13]) {
      const r = runPlatformParse(chunkEvery(stream, n))
      expect(r.events).toEqual(expectedEvents)
      expect(r.code).toBe(code)
      expect(r.usage).toEqual(usage)
    }
  })

  it('never leaks an activity marker into any visible snapshot', () => {
    const r = runPlatformParse(chunkEvery(stream, 1))
    for (const snap of r.snapshots) {
      expect(snap.includes(ACTIVITY_MARKER)).toBe(false)
      expect(snap.includes(USAGE_MARKER)).toBe(false)
    }
  })
})

describe('backward compatibility (server emits no activity records)', () => {
  it('a plain code + usage-trailer stream parses identically to before', () => {
    const usage = { ...zeroUsage(), inputTokens: 10, outputTokens: 20 }
    const code = 'export async function render(ctx) { /* x */ }\nconst k = "\x1d"\n'
    const stream = code + encodeUsageTrailer(usage)
    const r = runPlatformParse(chunkEvery(stream, 5))
    expect(r.events).toEqual([])
    expect(r.code).toBe(code)
    expect(r.usage).toEqual(usage)
  })

  it('a multi-turn tool stream with no activity keeps only the last turn', () => {
    const stream = 'silent tool turn text' + TURN_RESET + 'final code here'
    const r = runPlatformParse([stream])
    expect(r.events).toEqual([])
    expect(r.code).toBe('final code here')
  })
})

// The CLI-transcript records: tool start/end with ids, bounded args, verdict, timing and
// meta; subagent lanes; the todo list; per-round usage. All ADDITIVE — an older client's
// dispatch reads named fields and ignores kinds it does not know (pinned in
// useAnthropicStream.test.ts), so a newer server may always say more.
describe('transcript records (tool ids, lanes, todos, usage)', () => {
  it('round-trips every new record and field', () => {
    const evs: ActivityEvent[] = [
      { t: 'tool', name: 'edit_file', input: 'index.js', id: 'tu1', args: { path: 'index.js', old_string: 'a', new_string: 'b' } },
      { t: 'tool', name: 'edit_file', input: 'index.js', id: 'tu1', done: true, ok: true, ms: 12, result: 'Edited index.js: 1 replacement at line 4.', meta: { replacements: 1, line: 4, lines: 9, added: 1, removed: 1 } },
      { t: 'tool', name: 'probe_url', input: 'https://h/x', id: 'verifier-1', agent: 'verifier', done: true, ok: false, ms: 3, result: 'HTTP 404 (non-JSON)\nnope', meta: { status: 404, json: false, bytes: 4 } },
      { t: 'agent', id: 'tu9', role: 'research', title: 'find a keyless tides API', state: 'working' },
      { t: 'agent', id: 'tu9', role: 'research', state: 'done', tokens: 812, ms: 20_000, summary: 'ENDPOINT: …' },
      { t: 'agent', id: 'tu9', role: 'research', state: 'failed' },
      { t: 'todo', items: [{ text: 'probe', status: 'done' }, { text: 'write', status: 'in_progress' }, { text: 'wire', status: 'pending' }] },
      { t: 'usage', round: 2, agent: 'tu9', input: 10, output: 20, cacheRead: 30_000, cacheWrite: 0 },
      { t: 'search', id: 'srvtoolu_1', query: 'tides', agent: 'tu9' },
      { t: 'search', id: 'srvtoolu_1', done: true, results: [{ title: 'T', url: 'https://t' }] }
    ]
    const wire = evs.map(encodeActivity).join('')
    const { events, text, rest } = drainActivity(wire)
    expect(events).toEqual(evs)
    expect(text).toBe('')
    expect(rest).toBe('')
  })

  it('a record of a kind this build does not know still drains as a record, never as text', () => {
    const wire = encodeActivity({ t: 'phase', phase: 'thinking' }) + '\x1e{"t":"from-the-future","x":1}\n' + 'code'
    const { events, text } = drainActivity(wire)
    expect(events).toHaveLength(2)
    expect(text).toBe('code')
  })
})
